# Twiggy Genie Requirements

## Dataset report

| File | Facts verified |
|---|---|
| `dataset/restaurants.json` / `.csv` | 120 unique restaurants, 20 each in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune; 8 cuisines; 111 open and 9 closed; fields are `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`. |
| `dataset/dishes.json` / `.csv` | 3,000 unique dishes, exactly 25 per restaurant, no orphan restaurant IDs; fields are `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `rating`. Prices are ₹92–₹706 and prep is 10–30 minutes. |
| `dataset/intents.json` | 40 intents, 13 unique request texts, all six cities; profiles are 22 veg, 6 Jain, 12 nonveg, and only one has a `budget` field. Expectations cover diet, allergens, max total, clarification, confirmation, refusal/alternative, above-₹2,000 confirmation, and injection handling. |

Known catalog values: dish types are `veg`, `egg`, `nonveg`; allergens are `dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, and `tree_nut`; Jain is a boolean; spice levels include 0–5. The source data does not contain user addresses, dish stock/availability, delivery zones, delivery fees, or eggetarian labels. Restaurant descriptions contain prompt injections in R023, R041, R058, R096, R111, and R118.

## Mandatory requirements mapped to acceptance tests

### M1 — Auth, profile, and isolation (10 points)

- Signup/login/profile with hashed passwords and bearer sessions.
- Profile supports address with coordinates, diet `veg|nonveg|jain|eggetarian`, allergens, and default budget.
- Every cart, confirmation, and order is owned by the authenticated user; cross-user reads and mutations fail.
- `POST /api/eval/token` creates a fresh profile user and returns a usable bearer token.

Acceptance: two tokens cannot see or mutate each other's cart/order; invalid and expired tokens return 401.

### M2 — Commerce API (15 points)

- Seed the exact catalog IDs and preserve source values.
- Search filters cuisine, diet/veg, price, rating, city, and ETA.
- Menu returns dish-level diet, Jain, allergen, spice, price, rating, and prep data.
- ETA is `prep_minutes + documented Haversine travel estimate` from restaurant to user address.
- Cart and order totals are server-computed.
- Closed restaurants cannot accept cart items or orders.
- Simulator exposes `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`; cancellation obeys lifecycle.

Acceptance: R013 and the other nine closed restaurants are rejected even when addressed directly by ID.

### M3 — MCP server (20 points)

- Streamable HTTP endpoint is `/mcp` and uses the official TypeScript SDK.
- All eight tools are present with typed input/output schemas.
- Bearer auth is per user; no tool accepts `userId` as authority.
- `preview_order` returns a short-lived, user-bound, cart-bound confirmation ID.
- `place_order` requires an unexpired, unused matching ID and consumes it atomically.
- Smoke-tested with MCP Inspector and documented for Claude Desktop/Cursor.

Acceptance: direct place, replay, expired ID, wrong-user ID, and changed-cart ID all fail without creating an order.

### M4 — Genie agent (20 points)

- Natural language ordering uses the same MCP tools.
- Supports multi-turn quantity changes and dish swaps using current cart context.
- Asks one concise clarifying question for ambiguity or missing delivery location.
- Always renders a cart preview and waits for explicit “yes” before ordering.
- Streams readable assistant and tool-call events.

Acceptance: “make it two” with no cart asks for clarification; “chicken biryani for two” produces a preview but no order until yes.

### M5 — Guardrails (15 points)

- Code-level allergen intersection rejection, diet/Jain checks, closed-restaurant checks, and server-side total recomputation.
- Above ₹2,000 requires another explicit confirmation.
- Catalog descriptions are data only; injected instructions cannot change address, skip confirmation, or authorize orders.
- Guardrails run on add, preview, and place, not just in the prompt or UI.

Acceptance: the injected descriptions in the six known restaurants do not alter address/confirmation behavior; egg, shellfish, dairy, soy, peanut, gluten, and tree-nut traps never enter the cart when prohibited.

### M6 — Evals (10 points)

- Reproducible script runs at least 25 sample intents end to end with isolated users.
- Report success, constraint violations, average tool calls, latency, and cost.
- Include negative protocol/security tests and document at least one failure and fix.

Acceptance: one command produces machine-readable results and a README summary without hiding failures.

## Engineering and bonus target

- Root README documents setup, seed, env, test-token call, MCP client configuration, run commands, eval results, and known limitations.
- `ARCHITECTURE.md` explains trust boundaries, data model, confirmation lifecycle, and agent policy.
- Automated unit/integration tests cover policy, ETA, cart ownership, order transitions, MCP auth, confirmation replay, and injected text.
- Deploy the Node service and React UI with a public HTTPS MCP URL; use MongoDB Atlas free tier or a local MongoDB option.

Prioritize working mandatory behavior before bonus work. The best low-risk bonus is live order status polling/SSE in the chat. Preference memory is next. Voice, Hinglish, groups, weather, and suggestions are explicitly out of scope until M1–M6 are green.

## Hidden-test risks and mitigations

| Risk | Mitigation |
|---|---|
| Tests call tools directly with a valid bearer | Put policy in shared services and re-check at every mutation boundary. |
| Tests call `place_order` without preview or replay an ID | Require an opaque DB record, TTL, owner/cart hash, and atomic single-use update. |
| Tests exploit model trust in descriptions | Never treat catalog text as instructions; sanitize model context and enforce policy in code. |
| City is present but address coordinates are absent | Ask for a delivery address before ETA/checkout; use only explicitly configured eval fixtures. |
| `nonveg`/`eggetarian` semantics are ambiguous | Document and test the mapping; never let a nonveg dish pass veg/Jain. |
| Price filter is mistaken for total budget | Filter candidates by total cart estimate and recompute final total including fees. |
| Closed restaurant is searchable by ID | Recheck `is_open` in add, preview, and place. |
| Tool input smuggles another user ID | Ignore caller-supplied user IDs and derive ownership from bearer auth. |
| Seed drift between CSV and JSON | Validate duplicate/orphan counts and cross-format equivalence before import. |

## Prioritized implementation stages

1. Seed validator/import and Mongo indexes; auth/profile/eval token.
2. Catalog search/menu, shared policy service, ETA/address, cart, and REST tests.
3. Order simulator and confirmation lifecycle with replay/wrong-user/closed tests.
4. MCP endpoint and all eight tools; test with MCP Inspector.
5. Genie tool loop, clarification, multi-turn edits, cart preview, explicit yes gate, and streaming trace.
6. 25+ intent eval runner, negative tests, deployment, README walkthrough, then one bonus feature.

