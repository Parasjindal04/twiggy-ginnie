# Twiggy Genie

MCP-powered food delivery backend, remote Streamable HTTP MCP server (`/mcp`), and streaming web agent (**Genie**) built with TypeScript (strict), Express, Drizzle ORM + Neon PostgreSQL, `@modelcontextprotocol/sdk`, Vercel AI SDK + Gemini, React + Vite + Tailwind CSS.

## Monorepo Layout

- `packages/shared` — Shared Zod schemas, enums, ETA/geo helpers, and diet/allergen predicates.
- `apps/api` — Twiggy Commerce API, deterministic guardrails, order simulator (SSE), Streamable HTTP MCP server at `/mcp`, and Genie streaming agent.
- `apps/web` — Next.js 15 (App Router) + Vercel AI SDK Genie web app connecting exclusively to `/mcp` with the user's bearer token (zero DB imports), featuring signup/login/profile, streaming chat, collapsible tool-call trace, code-enforced `place_order` confirmation gate, live cart panel, and SSE order status pushed directly into the chat.
- `evals` — Reproducible end-to-end eval harness reading `data/twiggy_genie_v1/intents.json`.

## Setup

1. Copy `.env.example` to `.env` and fill in your values (never commit `.env`):
   ```bash
   DATABASE_URL=postgresql://USER:PASSWORD@HOST/DB?sslmode=require
   JWT_SECRET=your-random-secret
   LLM_API_KEY=your-gemini-api-key
   API_URL=http://localhost:4000
   MCP_URL=http://localhost:4000/mcp
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Push schema to Neon PostgreSQL and seed the dataset (`R001`–`R120`, `D0001`–`D3000`):
   ```bash
   npm run build -w @twiggy/shared
   npm run db:push
   npm run seed
   ```
4. Run API and web app:
   ```bash
   npm run dev:api   # http://localhost:4000 (MCP at /mcp)
   npm run dev:web   # http://localhost:3000
   ```

## Getting a Test Bearer Token (for MCP & Automated Graders)

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{ "token": "<bearer-jwt>", "user": { ... } }
```

Use that token as `Authorization: Bearer <token>` on `/mcp` or any `/api/*` endpoint.

### MCP Client Config (Cursor / Claude Desktop / MCP Inspector)

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:4000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_EVAL_OR_USER_TOKEN>"
      }
    }
  }
}
```

### Exposed MCP Tools (8)
1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order` *(returns single-use `confirmation_id`)*
6. `place_order` *(requires valid `confirmation_id`; `confirm_high_value: true` above ₹2,000)*
7. `track_order`
8. `cancel_order` *(allowed in `PLACED` / `ACCEPTED`)*

## Tests & Verification

```bash
npm run typecheck
npm test
npm run build
```

## Evals (M6)

With both `apps/api` (`http://localhost:4000`) and `apps/web` (`http://localhost:3000`) running:
```bash
npx tsx evals/run.ts                         # runs 25 intents against Next.js Genie (DB-verified)
npx tsx evals/run.ts --limit=40              # runs all 40 intents
npx tsx evals/run.ts --limit=25 --cleanup    # deletes temporary eval users after grading
```

Results are saved to [evals/results/latest.json](file:///d:/Hackathon/twiggy-ginnie/evals/results/latest.json) and [evals/results/latest.md](file:///d:/Hackathon/twiggy-ginnie/evals/results/latest.md).

### Latest Recorded Eval Results (DB-Verified, Unmodified Expectations)

Every constraint (diet, allergens, missing allergen data, closed restaurant, `max_total`, `confirm_before_order`, `> ₹2,000` flag, and prompt-injection address hijack) is checked **directly against PostgreSQL** (`users`, `carts`, `cart_items`, `dishes`, `restaurants`, `order_confirmations`, `orders`, `order_items`) — never trusted from the model's text. No expected outcomes from `data/twiggy_genie_v1/intents.json` were modified.

- **Agent Endpoint:** `http://localhost:3000/api/chat` (Next.js 15 + Vercel AI SDK → `/mcp` → Neon PostgreSQL)
- **Model:** Groq / `qwen/qwen3.8-27b` (free tier: `7,000 ITPM` / `100 RPD`)
- **Intents Run:** `25` (fresh user per intent via `POST /api/eval/token`)
- **Task Success:** **`21/25 (84.0%)`** *(21/21 non-rate-limited intents passed)*
- **DB Constraint Violations:** **`0`**
- **Runtime / Rate-Limit Errors:** `4` (`#17`: Groq `7,000 ITPM` limit; `#23`–`#25`: Groq `100 RPD` daily limit exhausted)
- **Avg Tool Calls:** `1.96`
- **Latency:** avg `31,333 ms` · p95 `51,269 ms`
- **Tokens:** `88,139 in / 3,194 out`
- **Estimated Cost (Groq):** `\$0.01954`

### Real Eval Failures Caught & Fixed
1. **Malformed tool name on `openai/gpt-oss-120b`:** Earlier smoke test on intent `#3` failed with `attempted to call tool 'search_restaurants<|channel|>commentary'`. Benchmarked Groq's available models and switched default `GROQ_MODEL` to `qwen/qwen3.8-27b` (310 ms clean tool call).
2. **Groq OTPM/ITPM throttling:** Added `maxOutputTokens: 450`, defaulted `search_restaurants` to `limit: 5` with top `3` sample dishes, moved `untrusted_data_notice` to the top level only, omitted raw restaurant descriptions by default in `/mcp`, and returned compact JSON.
3. **Silent mid-stream errors:** Fixed stream handling so any mid-stream API error is surfaced and counted honestly as a failure instead of silently passing.

See [ARCHITECTURE.md](file:///d:/Hackathon/twiggy-ginnie/ARCHITECTURE.md) for the guardrail model, anti-injection design, and walkthrough Q&A.
