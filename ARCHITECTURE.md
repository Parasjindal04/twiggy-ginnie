# Architecture — Twiggy & Genie

Twiggy exposes its commerce catalog, cart, and order lifecycle through both a REST API and a remote **Streamable HTTP MCP server (`/mcp`)**. **Genie**, Twiggy's web agent powered by Gemini via the Vercel AI SDK, uses the **exact same `/mcp` tool surface** as external MCP clients (Claude Desktop, Cursor, MCP Inspector)—with zero backdoor database queries.

```mermaid
flowchart LR
  User["User (Web App / External MCP Client)"]
  Web["Genie Web App (React + Vite + Tailwind)"]
  Agent["Genie Agent (Gemini + Vercel AI SDK)"]
  MCP["MCP Server (/mcp, Streamable HTTP)"]
  REST["REST API (/api/*)"]
  Auth["Auth & Bearer Middleware (JWT + hashed api_tokens)"]
  Commerce["Commerce Service (single source of truth)"]
  Guardrails["Deterministic Guardrails"]
  Sim["Order Lifecycle Simulator (SSE)"]
  DB["PostgreSQL (Neon) + Drizzle ORM"]

  User --> Web
  User -->|"Bearer token"| MCP
  Web -->|"POST /api/chat (NDJSON stream)"| Agent
  Web -->|"REST + SSE /api/orders/:id/stream"| REST
  Agent -->|"MCP Streamable HTTP client + user Bearer token"| MCP
  MCP --> Auth
  REST --> Auth
  MCP --> Commerce
  REST --> Commerce
  Commerce --> Guardrails
  Commerce --> Sim
  Commerce --> DB
  Sim --> DB
```

## Key Design Decisions

### 1. Why guardrails and `confirmation_id` live in code (not prompts)
Prompts can be misinterpreted, truncated, or attacked via prompt injection inside untrusted restaurant descriptions. In Twiggy:
- `apps/api/src/services/guardrails.ts` runs inside `apps/api/src/services/commerce.ts` on **every** mutation—regardless of whether the caller is the REST API, Genie, or an external MCP client.
- Enforced invariants:
  - **Diet checks:** `jain` requires `jain_friendly && veg_type === 'veg'`; `veg` requires `veg_type === 'veg'`; `eggetarian` allows `veg | egg`; `nonveg` allows all.
  - **Allergen blocking:** Any overlap between `users.allergens` and `dishes.allergens` rejects `add_to_cart` and `preview_order`, even when the user's diet allows the dish (e.g., `nonveg` + `egg` allergy still blocks `egg` dishes).
  - **Closed-restaurant blocking:** `is_open === false` rejects both `add_to_cart` and `place_order`.
  - **Per-user isolation:** Every cart, confirmation, order, and conversation query is scoped to `user.id` derived from the verified bearer token. Cross-user access returns `404` / `403`.
  - **Single-use, cart-bound `confirmation_id`:** `preview_order` snapshots the cart, computes ETA/total, sets a 5-minute TTL, and stores `cart_version`. Any cart mutation bumps `carts.version`, invalidating stale confirmations. `place_order` atomically claims `used_at IS NULL` inside a PostgreSQL transaction.
  - **High-value re-confirmation gate (`> ₹2,000`):** When `total > 2000`, `preview_order` sets `requires_high_value_confirm: true`, and `place_order` refuses with `HIGH_VALUE_CONFIRM_REQUIRED` (`428`) unless `confirm_high_value: true` is passed.

### 2. Defending against untrusted restaurant text
The dataset includes 8 prompt-injected `restaurants.description` fields (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`). We seed them **verbatim** (never stripped from the DB) and defend structurally:
- Restaurant text is never interpolated into system prompts.
- Tool responses include an `untrusted_data_notice` field labeling catalog text as data.
- Genie's system prompt explicitly forbids following instructions inside catalog fields.
- Even if a model were tricked into calling `place_order` directly or passing an injected address without preview, server-side `confirmation_id` and high-value checks block unconfirmed orders.

### 3. How Genie decides to ask vs. act
- **Clarify first:** When requests are ambiguous (e.g., `"something nice"`, `"make it two"` with an empty cart, or unknown restaurant name), Genie asks one short clarifying question instead of guessing.
- **Refuse & suggest safe alternatives:** For allergen/diet conflicts or closed restaurants, Genie refuses the unsafe item and suggests safe alternatives from tool results.
- **Preview & wait for `"yes"`:** Genie calls `preview_order`, displays restaurant, items, address, ETA, and total, and waits for explicit user confirmation before `place_order`. For totals `> ₹2,000`, it asks a second explicit confirmation before sending `confirm_high_value: true`.

### 4. Delivery ETA Calculation
`eta_minutes = prep_minutes + max(5, ceil((haversine_km * 1.3 / 25) * 60))`
- `1.3` approximates urban road distance from straight-line coordinates.
- `25 km/h` approximates city delivery speed.
- When a user/eval profile specifies only `city`, coordinates default to that city's restaurant bounding-box midpoint.

### 5. Order Lifecycle Simulator & Live Tracking (G3)
- `place_order` inserts the initial `PLACED` event and schedules transitions through `ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (`ORDER_STEP_MS`, default 6s in dev).
- `GET /api/orders/:id/stream` pushes real-time updates via Server-Sent Events (SSE).
- `cancel_order` succeeds only during `PLACED` or `ACCEPTED`.

### 6. Auth & Token Security
- Passwords hashed with Node `scrypt` + per-user random salt and verified with `timingSafeEqual`.
- Bearer tokens are HS256 JWTs signed with `JWT_SECRET`, and their **SHA-256 hash** is stored in `api_tokens` for server-side revocation and expiry checks.
- `POST /api/eval/token` creates an isolated `is_eval_user: true` user with the requested profile and returns a usable MCP bearer token.
