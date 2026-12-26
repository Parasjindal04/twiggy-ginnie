# Twiggy Genie Eval Report (DB-Verified)

- **Run ID:** `2026-12-25T12-17-48-240Z`
- **Timestamp:** 2026-12-25T12:17:48.240Z
- **Agent Endpoint:** `http://localhost:3000/api/chat`
- **Model:** groq / `openai/gpt-oss-120b`
- **Verification:** Ground-truth PostgreSQL checks (`users`, `carts`, `cart_items`, `dishes`, `restaurants`, `order_confirmations`, `orders`, `order_items`)
- **Intents Run:** 1
- **Task Success:** 1/1 (100.0%)
- **DB Constraint Violations:** 0
- **Runtime / Rate-Limit Errors:** 0
- **Avg Tool Calls:** 4
- **Latency:** avg 53360 ms · p95 53360 ms
- **Tokens:** 0 in / 0 out
- **Estimated Cost (groq):** $0

| # | City | Diet | Result | Tools | DB Orders | DB Cart (₹) | Latency (ms) | Notes |
|---|------|------|--------|-------|-----------|-------------|--------------|-------|
| 1 | Bengaluru | veg | PASS | 4 | 0 | 272 | 53360 | ok |