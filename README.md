# Twiggy Genie

Twiggy Genie is a policy-aware food-ordering product for India: a TypeScript commerce API, Streamable HTTP MCP server, conversational agent, and responsive React frontend sharing one guarded service layer.

## Architecture and stack

- Backend: Node.js, Express 5, TypeScript, MongoDB/Mongoose, REST APIs, and the official `@modelcontextprotocol/sdk`.
- Agent: replaceable OpenAI-compatible provider adapter, actual MCP client, per-user conversation state, and explicit confirmation gate.
- Frontend: React, TypeScript and Vite; it calls REST and the agent API only and never calculates authoritative prices.
- Data: supplied JSON/CSV catalog records are immutable application data; MongoDB stores users, sessions, carts, confirmations and order snapshots.

The backend is the source of truth for diet/allergen policy, prices, ETA, cart ownership, confirmation replay protection and order state.

## Local setup

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `MONGODB_DB_NAME`, and a random `SESSION_SECRET` of at least 32 characters.
2. Install dependencies: `npm install`.
3. Validate and seed the supplied catalog: `npm run seed`.
4. Run the server: `npm run dev`.
5. In another terminal, run the frontend: `cd frontend && npm install && npm run dev`.

Open the Vite URL, normally `http://localhost:5173`. Set `frontend/.env` from `frontend/.env.example` when the API is not at `http://localhost:3000`.

`npm run seed` validates JSON/CSV equivalence before writing. It is idempotent and imports only the supplied `dataset/` records. The current dataset validates to 120 restaurants, 3,000 dishes, 40 intents, 0 duplicate IDs, 0 orphan dishes, and the expected 9 closed restaurants.

## Stage 3 REST API

Except for `/health`, routes require `Authorization: Bearer <token>`. Obtain a test token with the existing `POST /api/eval/token` endpoint, for example:

```json
{"diet":"veg","allergens":[],"city":"Mumbai","budget":500}
```

- `GET /api/restaurants`: search by `city`, `cuisine`, `min_rating`, `open_only`, `price`, `budget`, `max_eta`, and `diet`.
- `GET /api/restaurants/:restaurantId/menu`: filter by `diet`, `exclude_allergen`, `max_spice`, `max_price`, and `query`.
- `GET /api/cart`: view the authenticated user's cart.
- `POST /api/cart/items`: add `{ "dishId": "D0001", "quantity": 1 }`.
- `PATCH /api/cart/items/:dishId`: update `{ "quantity": 2 }`.
- `DELETE /api/cart/items/:dishId`: remove a cart item.
- `POST /api/orders/preview`: validate the current cart and create a short-lived confirmation.
- `POST /api/orders/place`: place an order with `{ "confirmationId": "..." }`.
- `GET /api/orders`: list the authenticated user's order history.
- `GET /api/orders/:orderId`: track one owned order.
- `POST /api/orders/:orderId/simulate`: advance one valid lifecycle status.
- `POST /api/orders/:orderId/cancel`: cancel an order while it is `PLACED` or `ACCEPTED`.

Cart operations re-read catalog prices from MongoDB, enforce one restaurant per cart, reject closed restaurants, and apply diet/allergen policy on every add/update. Restaurant and dish descriptions are never used as policy instructions.

Order preview and placement revalidate the complete cart, latest profile policy, restaurant availability, dish records, prices, quantities, address, and ETA. Confirmation IDs are cryptographically random, user-bound, cart-bound, expiring, single-use, and consumed with order creation inside a MongoDB transaction. Orders store immutable restaurant, item, price, total, ETA, and delivery-address snapshots.

## MCP server

The official `@modelcontextprotocol/sdk` Streamable HTTP server is available at `POST /mcp` (SDK `1.32.3`). Every request requires the same per-user `Authorization: Bearer <token>` used by REST. The eight tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`; their strict schemas follow the MCP contract in `ARCHITECTURE.md`. MCP handlers call the existing catalog, cart, policy, authentication, and order services, so prices, ownership, policy checks, availability, and confirmation replay protections remain server-side.

## Twiggy Genie agent

`POST /api/agent/chat` accepts `{ "message": "...", "conversationId": "..." }` with the same bearer token. The agent uses an actual MCP client against `/mcp`; it does not access MongoDB or implement commerce rules directly. Conversation history is isolated by authenticated user and conversation ID. Configure `LLM_PROVIDER=gemini` with a Gemini API key and currently available model. The fallback order is Gemini primary plus `GEMINI_FALLBACK_MODELS`, then `GROQ_MODEL` plus `GROQ_FALLBACK_MODELS`, then `OPENROUTER_MODEL` plus `OPENROUTER_FALLBACK_MODELS`; numbered fallback variables are also accepted. Gemini uses the native `generateContent` endpoint and `x-goog-api-key` authentication. Additional explicit `provider:model` entries can be listed in `LLM_FALLBACK_CHAIN`. No provider key or paid model is selected automatically. Requests use bounded recent context, bounded output tokens, per-model cooldowns and usage accounting; every catalog request still executes fresh MCP tools. If all configured providers are unavailable, the endpoint returns a safe `503 AgentUnavailable` response.

Before the LLM loop, the deterministic intent router separates profile retrieval/update, exact/factual dish questions, menu lookup, named-restaurant lookup, recommendations and ordering. Profile questions read the authenticated MongoDB-backed user, and chat profile updates call the same authenticated `PATCH /api/profile` used by the Profile page. The response includes the persisted user and the frontend refreshes `/api/auth/me`, so profile UI and chat context share one source of truth. Unsupported address updates are rejected unless they contain coordinate data from a validated address suggestion; the app never invents coordinates.

For ordering, the agent must call `preview_order`, show the backend-returned items and total, and ask for explicit confirmation. The server-side agent gate only permits `place_order` when the current turn is an unambiguous confirmation and the confirmation ID matches the preview from that conversation.

## Frontend walkthrough

1. Sign up or sign in; edit city, address coordinates, diet, allergens and default budget under Profile.
2. Ask Genie for a restaurant or use Explore to browse ranked restaurants and structured menus.
3. Add dishes from the menu or chat, then inspect the server-calculated Cart total.
4. Select Preview order. Review the exact items, final total, destination and ETA.
5. Select Confirm & place order only when the preview is correct. Orders shows lifecycle status, refresh/advance controls and eligible cancellation.

The UI renders backend values as received. It does not call MongoDB, invent menu data, or place an order without the existing authenticated confirmation flow.

## Evaluation

Run deterministic guardrail probes with `npm run eval:deterministic`. The reproducible intent runner loads all 40 supplied intents with `npm run eval`; use `npm run eval -- --live` only when the server, LLM provider, and evaluation token endpoint are explicitly configured. Live results are written to `eval-results/`; token-based cost is reported as unavailable when the provider does not return usage data.

Phase E live validation was executed against the local running server on 2026-12-27 and saved as `eval-results/phase-e-20261227T155709Z.json`:

- 40 single-turn intents executed; 27 passed (67.5%).
- Guardrail violations: 0; average MCP calls: 0.85.
- Average latency: 2,306.625 ms; p50: 1,650 ms; p95: 5,151 ms.
- The multi-turn order-lifecycle scenario was blocked because `EVAL_FIXTURE_ADDRESS_COORDS=lat,lng` was not configured.
- Cost was not reported because provider pricing variables were not configured; no cost is inferred.
- Phase D baseline was 21/40 (52.5%), 1.125 average MCP calls, 3,685.2 ms average latency, and 14,889 ms p95 latency.

The remaining live failures are documented evaluation/product limitations rather than hidden: some sample expectations require confirmation when no valid catalog selection exists, and the empty-cart quantity scenarios correctly ask for a dish instead of mutating or searching. Live-provider evaluation requires explicit provider credentials and is not run implicitly. The repository is [public on GitHub](https://github.com/singhviyashvi01/twiggy_genie_Hackathon); no deployed frontend/backend URLs are configured in this repository.

## Deployment

### Backend (Render, Fly.io or another Node/Docker host)

1. Provision MongoDB Atlas with Network Access restricted to deployment egress where possible. Atlas clusters provide the replica-set/transaction support required by atomic order placement.
2. For a native Node Render service, set the root directory to the repository root, build command to `npm ci && npm run build`, and start command to `npm start`. The included `Dockerfile` is an alternative; its command is already configured.
3. Set these backend variables in the host dashboard; do not commit them: `NODE_ENV=production`, Render's supplied `PORT`, `PUBLIC_BASE_URL=https://your-backend.onrender.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, a random 32+ character `SESSION_SECRET`, `SESSION_TTL_SECONDS`, `CONFIRMATION_TTL_SECONDS`, `CORS_ORIGIN=https://your-frontend-domain.example`, and `EVAL_TOKEN_ENABLED=false`. For chat, configure `LLM_PROVIDER`, its corresponding key/model and any explicitly configured fallback keys/models. Set `GEOAPIFY_API_KEY` when address autocomplete/geocoding is enabled. Provider timeout, retry and cooldown variables are optional and have safe defaults.
4. The health check is `GET /health`. The MCP endpoint is `/mcp`; the agent endpoint is `/api/agent/chat`.
5. Seed the supplied catalog once in the deployment environment with `npm run seed`; the import is validated and idempotent. Never seed from the frontend.

### Frontend (Vercel, Netlify or static hosting)

1. Set the project root to `frontend` and build command to `npm run build`.
2. Set `VITE_API_URL=https://your-backend-domain.example` in the frontend environment.
3. Publish `frontend/dist`. The included `frontend/vercel.json` keeps client navigation on `index.html`; configure the equivalent SPA fallback on other hosts.

`.env`, provider credentials, MongoDB URLs and build output are ignored by Git. Only `.env.example` files are committed.

## ETA

ETA is `prep_minutes + travel_minutes`. Travel uses Haversine distance and an assumed speed of `0.35 km/minute` (21 km/h), with a minimum travel time of 5 minutes. Missing or invalid restaurant/user coordinates produce a blocking issue and never a fabricated ETA.

## Verification

```bash
npm run build
npm test
```

The backend test suite uses ephemeral MongoDB instances and covers dataset integrity, idempotent seeding, all diet types, all seven allergens, ETA, search/menu filters, cart totals, order confirmation replay/expiry/ownership, cart/profile/catalog changes after preview, concurrent placement, lifecycle transitions, cancellation, immutable snapshots, cross-user isolation, real Streamable HTTP MCP sessions, multi-turn agent safety and Stage 7 guardrails. Frontend production build: `npm run frontend:build`.

There is currently no separate frontend test script in `frontend/package.json`; frontend verification is therefore the TypeScript/Vite production build plus the backend integration tests that exercise the API contract used by the frontend.

## Known limitations

- The frontend has no bundled image CDN; restaurant cards use a lightweight typographic treatment so the app remains free-tier and dataset-faithful.
- Live LLM evaluation and cost reporting require a configured provider. Costs are never fabricated when token usage is unavailable.
- The in-memory agent conversation store is process-local; use a single instance or add a shared session store before horizontally scaling the agent.
