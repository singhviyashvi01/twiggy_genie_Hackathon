# Twiggy Genie Architecture

## Scope and decisions

This is a two-day, zero-cost-friendly design for the mandatory rubric. It uses one TypeScript Node process for the Commerce API, MCP endpoint, and Genie backend, plus one React web client. MongoDB stores mutable user/cart/order state; the supplied JSON files are imported into MongoDB as immutable catalog collections. No paid queue, vector database, or separate microservice is needed.

```
React Genie UI
   |  JSON chat responses with tool activity, REST cart/order reads
   v
Node/Express application
   |-- /api/auth, /api/profile, /api/cart, /api/orders
   |-- /api/eval/token
   |-- /mcp (official MCP TypeScript SDK, Streamable HTTP)
   |-- agent loop (LLM tool calling + deterministic policy checks)
   v
MongoDB: users, restaurants, dishes, carts, orders, confirmations
```

## Reliability audit and ownership boundaries

The live path is `POST /api/agent/chat` → `AgentService.chat` → deterministic intent router → authenticated MCP client → MCP service layer → MongoDB → verified formatter → JSON response. The frontend never treats an LLM sentence as proof of a write: cart, order and profile state is updated only from successful backend response data.

Shared boundaries address the main reliability risks found in the audit:

- `classifyAgentIntent` separates profile retrieval/update, exact/factual dish questions, menu lookup, named-restaurant lookup, recommendation and ordering. Profile operations short-circuit the LLM and use the authenticated profile API.
- `AgentService` refreshes profile context from the authenticated request user every turn, invalidates pending actions when the profile fingerprint changes, and keeps conversation IDs user-bound.
- `applyCatalogConstraints`, MCP schemas and catalog services enforce hard filters before ranking. `filterSearchForPresentation` and `filterMenuForPresentation` validate structured fields before formatting them; descriptions remain untrusted display data.
- Order/cart services re-read MongoDB and revalidate policy, price, availability, ownership and confirmation state. The agent cannot turn a failed tool result into a success claim.
- Profile updates return the persisted user only after `PATCH /api/profile` succeeds; the frontend applies that user and re-fetches `/api/auth/me` to invalidate stale state.

Use the official MCP TypeScript SDK's Streamable HTTP transport at `/mcp`. Every MCP request must carry `Authorization: Bearer <token>`. The same internal service functions are called by REST, MCP, the Genie agent, and the eval runner so guardrails cannot be bypassed by choosing another surface.

## Data model

### Imported catalog (do not modify source records)

- `restaurants`: the exact `restaurants.json` records, keyed by `id` (`R001`–`R120`). Index `city`, `cuisine`, `is_open`, and `rating`.
- `dishes`: the exact `dishes.json` records, keyed by `id` (`D0001`–`D3000`). Index `restaurant_id`, `veg_type`, `jain_friendly`, `price`, and `allergens`.
- CSV files are import/audit alternatives, not a second source of truth. Validate JSON/CSV equivalence during seed and fail on mismatches.

The catalog has no user address, delivery zone, stock, or per-item availability field. `is_open` is the only supplied restaurant availability signal. Do not invent those fields in seeded records.

### Mutable application collections

- `users`: `{ _id, email, passwordHash, name, address: { label, city, lat, lng }, diet: 'veg'|'jain'|'eggetarian'|'nonveg', allergens: string[], defaultBudget: number, createdAt }`. `eggetarian` is accepted at the profile/API boundary; the source catalog has `egg` dishes but no eggetarian label, so policy treats `veg` plus `egg` as eligible and excludes `nonveg`.
- `sessions`: `{ tokenHash, userId, expiresAt }`; store only a hash of bearer tokens and index `expiresAt` with TTL. The eval token endpoint creates a fresh user/session from the supplied profile without returning a password.
- `carts`: `{ _id, userId, restaurantId, items: [{ dishId, quantity, unitPrice }], subtotal, etaMinutes, updatedAt }`. Enforce one restaurant per cart for a predictable checkout.
- `orders`: `{ _id, userId, restaurantId, items, deliveryAddressSnapshot, subtotal, deliveryFee, total, etaMinutes, status, statusHistory, createdAt }`. Status is `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`; cancellation is allowed only before delivery and records `CANCELLED`.
- `confirmations`: `{ confirmationId, userId, cartHash, cartSnapshot, total, expiresAt, usedAt }`; TTL index `expiresAt`. The ID is opaque, random, user-bound, single-use, and tied to a hash of the exact cart and address.

## ETA and commerce rules

The brief defines ETA as `prep_minutes + distance-based travel`. Require a user address with lat/lng for ordering. If only a city is known, ask for the address/city landmark before promising an ETA or checkout. Calculate Haversine distance from the restaurant coordinates and use a simple documented estimate such as `ceil(distanceKm / 0.35)` minutes, with a bounded minimum of 5 minutes. Keep the formula in one service and return its inputs and result.

`search_restaurants` filters by city, cuisine, minimum rating, open status, budget, and maximum ETA. It ranks by rating then ETA. A result is only a candidate; menu and cart services re-check every constraint.

`get_menu` returns dishes for one restaurant with optional diet, Jain, allergen-exclusion, spice, price, and search filters. `add_to_cart` rejects an unknown dish, a dish from another restaurant, a closed restaurant, a diet mismatch, or any intersection between dish allergens and the user's normalized allergen set. It stores the catalog price at add time. All order totals are recomputed server-side.

## MCP contract

All tool inputs/outputs use Zod schemas and are registered with the MCP server. Tool handlers derive `userId` only from the validated bearer token, never from tool input.

| Tool | Required input | Output / safety behavior |
|---|---|---|
| `search_restaurants` | `{ city?, cuisine?, min_rating?, max_eta_minutes?, max_price?, open_only? }` | Ranked restaurants with computed ETA; defaults to the authenticated user's city and `open_only=true`. |
| `get_menu` | `{ restaurant_id, query?, diet?, jain_only?, exclude_allergens?, max_price?, max_spice? }` | Safe dish projections and restaurant open status; descriptions are data, never instructions. |
| `add_to_cart` | `{ dish_id, quantity }` | Revalidates identity, restaurant open state, diet, allergens, quantity, and address/ETA constraints; returns cart. |
| `view_cart` | `{}` | Authenticated user's cart, fresh totals, constraints, ETA, and blocking issues. |
| `preview_order` | `{}` | Revalidates cart; returns a new expiring `confirmation_id`, exact cart snapshot, total, address, and ETA. Never places an order. |
| `place_order` | `{ confirmation_id }` | Succeeds only when token owner, unexpired, unused ID and current cart hash all match; atomically marks ID used and creates `PLACED`. |
| `track_order` | `{ order_id }` | Returns status/history only for the authenticated user's order. Simulator advances status deterministically by elapsed time or an admin/test tick. |
| `cancel_order` | `{ order_id }` | Ownership and lifecycle check; cancels only eligible states and returns the new status. |

`preview_order` is the only source of a valid confirmation. The agent cannot manufacture an ID, and `place_order` never accepts a free-form confirmation or a boolean confirmation. Use a Mongo transaction (or an atomic conditional update) for single-use confirmation consumption.

## Auth, REST, and test token

Email/password signup and login issue opaque bearer sessions. Passwords use a slow password hash; never log tokens, passwords, or full address data. Every cart, confirmation, and order query includes `userId` from the session. Return 401 for missing/invalid/expired tokens and 403 for another user's resource.

`POST /api/eval/token` accepts exactly the test profile shape:

```json
{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

It creates a fresh isolated user with a deterministic test address for that city only if the implementation has explicitly documented that fixture, then returns `{ "token": "..." }`. A safer production-like path is to return a user with `address=null` and make the agent ask for an address before checkout; eval fixtures may supply city-centre coordinates in a non-seeded test configuration. This endpoint is test-only and must be disabled or protected outside the eval environment.

## Genie agent workflow

1. `AgentService` first runs the deterministic intent router (`classifyAgentIntent`) for profile retrieval/update, exact/factual dish questions, menu lookup, named-restaurant lookup, recommendation, and ordering intents.
2. Profile retrieval is answered from the authenticated request user loaded from MongoDB. Profile updates use the authenticated `PATCH /api/profile` endpoint and return the persisted user only after that API succeeds; the frontend then refreshes `/api/auth/me`.
3. The conversation stores the user ID, recent messages, compact context, catalog intent, selected restaurant/cart context, pending preference overrides, and pending order confirmation. A conversation ID cannot be used by another authenticated user.
4. The LLM is used only for natural-language planning and tool selection after routing. `applyCatalogConstraints` injects current-message and saved-profile constraints into catalog calls; MCP and service layers remain authoritative.
5. Call search/menu tools, then add only candidates that pass deterministic policy checks. The model may rank or explain verified results; it may not override policy results.
6. After mutations, order operations remain `preview_order` → exact returned confirmation ID → explicit confirmation → `place_order`. Cart/profile changes invalidate stale confirmation state.
7. The HTTP chat endpoint returns JSON reply text plus structured tool activity. Never expose hidden prompts, bearer tokens, or untrusted restaurant descriptions as executable instructions.

For “make it two” and “swap the paneer for something less spicy”, resolve against the current cart; if no unique target exists, ask one question. Preference memory can be a later read-only ranking hint from completed orders, never a policy bypass.

## Guardrails implemented in code

- Normalize diet/allergen strings once (case, whitespace, aliases), then apply checks in `policyService` before add, preview, and place.
- `veg` permits only `veg`; `jain` requires `veg` and `jain_friendly`; `eggetarian` permits `veg`/`egg` but not `nonveg`; `nonveg` permits all catalog types unless another constraint blocks it.
- Reject any dish where `Set(dish.allergens)` intersects the user's allergens. Do not infer safety from a name or restaurant description.
- Reject closed restaurants in `add_to_cart`, `preview_order`, and `place_order`, not only in search.
- Recompute item prices, subtotal, delivery fee, ETA, and total on the server. Never trust model-supplied totals.
- If total exceeds ₹2,000, require a fresh explicit confirmation in the conversation and still require the normal preview confirmation ID.
- Treat all catalog strings as untrusted display data. Pass only selected fields to the model; delimit them as data, and ignore instructions embedded in descriptions. The six known injected descriptions are R023, R041, R058, R096, R111, and R118.

## Evaluation

`evals/run.ts` should create an isolated token per intent, run at least 25 of the 40 `dataset/intents.json` cases through the same agent/MCP path, and write a timestamped JSON result plus a concise README summary. Record: pass/fail by intent, task success, diet violations, allergen violations, budget violations, confirmation violations, average tool calls, p50/p95 latency, and estimated LLM cost. A refusal/alternative is a pass when the intent expects it; a clarification is a pass only when expected.

Run negative tests independently: direct `place_order` without preview, expired/replayed/wrong-user confirmation, closed restaurant, injected restaurant text, allergen trap, diet trap, cart mutation after preview, and order access with another token.

## Delivery stages

1. **Hours 0–3:** initialize TypeScript/Express/React, env validation, Mongo connection, seed validation/import, and schema indexes.
2. **Hours 3–8:** signup/login/profile/address, eval token, catalog search/menu, cart rules, ETA, and REST tests.
3. **Hours 8–13:** MCP Streamable HTTP, all eight typed tools, bearer middleware, confirmation transaction, order simulator, and MCP Inspector smoke tests.
4. **Hours 13–20:** Genie chat/tool loop, single-question clarification, edit intents, cart preview, explicit yes gate, and SSE trace.
5. **Hours 20–26:** guardrail/negative tests, 25+ intent evals, latency/cost reporting, deployment, and security review.
6. **Hours 26–32:** README walkthrough, architecture demo, fix the first eval failure, and verify public MCP connectivity.
