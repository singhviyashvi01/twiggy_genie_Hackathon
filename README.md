# Twiggy Genie

Twiggy Genie is a profile-aware food discovery and ordering application for India. A user can search the real restaurant and dish catalogue in natural language, browse menus, manage a server-calculated cart, preview an order, explicitly confirm it, and track or cancel it. The conversational agent uses the same authenticated backend and MCP tools as the rest of the application; it does not have a separate catalogue or checkout implementation.

The project is built around one rule: restaurant, dish, price, availability, policy and order facts come from the backend and database. The language model can interpret a request and explain results, but it cannot invent menu records, override allergies, calculate authoritative totals, or place an order without the existing confirmation flow.

## Repository layout

```text
.
├── src/                 Express + TypeScript backend
│   ├── agent/           Genie orchestration and provider adapters
│   ├── config/          Environment and MongoDB configuration
│   ├── mcp/             Streamable HTTP MCP server and eight tools
│   ├── models/          Mongoose models
│   ├── routes/          REST API routes
│   └── services/        Catalog, policy, cart, order, ETA and geocoding logic
├── frontend/            React + TypeScript + Vite client
├── data/                Supplied restaurant and dish dataset
├── scripts/seed.ts      Validating, idempotent catalogue seed command
├── tests/               Backend, MCP, agent and guardrail tests
├── evals/               Deterministic and optional live evaluation runner
├── ARCHITECTURE.md      Detailed architecture and design decisions
└── .env.example         Backend environment reference
```

## Technology

- Backend: Node.js, Express 5, TypeScript, Mongoose 9 and MongoDB Atlas-compatible MongoDB.
- Frontend: React 19, TypeScript and Vite.
- Authentication: bcrypt password hashes and opaque bearer sessions stored in MongoDB.
- Validation: Zod at API and MCP boundaries.
- AI integration: provider adapters for Gemini, OpenAI-compatible providers, Groq and optional OpenRouter, with bounded retries and provider-aware fallback routing.
- Tool protocol: the official `@modelcontextprotocol/sdk` over Streamable HTTP at `/mcp`.
- Security: Helmet, CORS, request-size limits, strict ownership checks, server-side policy checks and server-side price recalculation.

## Local setup

### Prerequisites

- Node.js with npm.
- MongoDB. MongoDB Atlas is supported; local MongoDB also works with the default URI.
- An LLM provider key only if you want to use Genie chat.
- A Geoapify key if you want address autocomplete and geocoded ETA calculations.

### Install

From the repository root:

```bash
npm install
npm install --prefix frontend
```

### Configure the backend

```bash
cp .env.example .env
```

At minimum, set a MongoDB URI and a session secret of at least 32 characters:

```dotenv
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/<database>?retryWrites=true&w=majority
MONGODB_DB_NAME=twiggy_genie
SESSION_SECRET=<long-random-secret>
CORS_ORIGIN=http://localhost:5173
```

For Gemini chat, use the explicit Gemini key:

```dotenv
LLM_PROVIDER=gemini
GEMINI_API_KEY=<gemini-key>
LLM_MODEL=<available-gemini-model>
```

`LLM_API_KEY` remains supported for backwards compatibility. Groq and OpenRouter are opt-in: they are considered only when their own key and model are configured, and no paid model is selected silently.

For address suggestions and coordinate persistence:

```dotenv
GEOAPIFY_API_KEY=<geoapify-key>
```

### Configure the frontend

```bash
cp frontend/.env.example frontend/.env
```

The local value is:

```dotenv
VITE_API_URL=http://localhost:3000
```

LLM and Geoapify keys belong only in the backend `.env`; never put them in `frontend/.env` or a `VITE_` variable.

### Seed the catalogue

```bash
npm run seed
```

The command validates the supplied dataset, preserves source IDs and upserts catalogue records. It is safe to run again and does not fabricate restaurants or dishes.

### Run locally

Use two terminals:

```bash
# Terminal 1 — backend at http://localhost:3000
npm run dev
```

```bash
# Terminal 2 — frontend at http://localhost:5173
npm run dev --prefix frontend
```

The backend binds to `0.0.0.0` and reads the hosting platform’s `PORT`. Check the unauthenticated health endpoint with:

```bash
curl http://localhost:3000/health
```

## Environment reference

The complete non-secret references are [.env.example](.env.example) and [frontend/.env.example](frontend/.env.example).

### Runtime and database

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | No | `development`, `test` or `production`. |
| `PORT` | No | Backend port; defaults to `3000`. |
| `PUBLIC_BASE_URL` | Production | Public HTTPS backend URL used when the agent reaches deployed MCP. |
| `MONGODB_URI` | Yes in production | MongoDB or MongoDB Atlas URI. |
| `MONGODB_DB_NAME` | No | Database name; defaults to `twiggy_genie`. |
| `SESSION_SECRET` | Yes | At least 32 characters. |
| `SESSION_TTL_SECONDS` | No | Bearer-session lifetime. |
| `CONFIRMATION_TTL_SECONDS` | No | Order-preview confirmation lifetime. |
| `CORS_ORIGIN` | Production | Frontend origin; use the exact Vercel origin in production. |

### AI providers and usage controls

| Variable | Purpose |
| --- | --- |
| `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Primary/provider-compatible configuration. |
| `GEMINI_API_KEY`, `GEMINI_TIMEOUT_MS` | Gemini credentials and timeout. |
| `GEMINI_FALLBACK_MODELS`, `GEMINI_FALLBACK_MODEL`, `_2`, `_3` | Explicit Gemini model fallbacks. |
| `GROQ_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODEL`, `GROQ_TIMEOUT_MS` | Optional Groq provider. |
| `GROQ_FALLBACK_MODEL`, `_2`, `GROQ_FALLBACK_MODELS` | Explicit Groq fallbacks. |
| `OPENROUTER_API_KEY` or `OPEN_ROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL` | Optional OpenRouter provider. |
| `OPENROUTER_FALLBACK_MODELS`, `OPENROUTER_FALLBACK_MODEL`, `_2`, `_3` | Explicit OpenRouter fallbacks. |
| `LLM_FALLBACK_CHAIN` | Ordered `provider:model` entries after the primary provider. |
| `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES`, `LLM_RETRY_BASE_MS` | Global timeout and bounded retry controls. |
| `LLM_PRIMARY_COOLDOWN_MS`, `LLM_QUOTA_COOLDOWN_MS` | Cooldowns after temporary or quota failures. |
| `LLM_MAX_OUTPUT_TOKENS` | Maximum generated output length. |
| `LLM_INPUT_PRICE_PER_1K`, `LLM_OUTPUT_PRICE_PER_1K` | Optional prices for evaluation cost reporting. |

### Address and evaluation

| Variable | Purpose |
| --- | --- |
| `GEOAPIFY_API_KEY` | Server-side Geoapify key for India-restricted autocomplete/geocoding. |
| `GEOAPIFY_BASE_URL`, `GEOAPIFY_AUTOCOMPLETE_URL`, `GEOAPIFY_TIMEOUT_MS` | Geoapify endpoints and timeout. |
| `EVAL_MODE`, `EVAL_TOKEN_ENABLED` | Evaluation-only behavior; keep token access disabled publicly. |
| `EVAL_FIXTURE_ADDRESS_COORDS` | Optional deterministic coordinates for order-flow evaluation. |
| `LOG_LEVEL` | Logging verbosity. |

## Test logins and evaluation access

No username, password, API key or bearer token is committed. There is no seeded public test account. Create a normal account through the signup screen or API:

```bash
curl -X POST http://localhost:3000/api/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"<12+ character password>","name":"Your Name","city":"Mumbai","diet":"veg","allergens":[],"foodPreferences":[],"budget":500}'
```

Use the returned token as `Authorization: Bearer <token>` for protected requests. The signup contract can also include a selected, geocoded address.

For private automated evaluation only, set `EVAL_TOKEN_ENABLED=true` and call:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":[],"city":"Mumbai","budget":500}'
```

This creates a fresh evaluation user and returns exactly `{ "token": "..." }`. It is not a normal login flow and should not be enabled on a public deployment.

## Feature status

| Area | Status | Notes |
| --- | --- | --- |
| Signup and login | Implemented | Bearer sessions, password hashing and authenticated user lookup. |
| Profile | Implemented | Name, city, diet, allergens, food preferences, budget and selected Geoapify coordinates. |
| Restaurant and dish discovery | Implemented | Database-backed city, open-status, diet, allergen, price, spice, text and ETA filtering. |
| Explore and visual menu | Implemented | Structured dish cards and direct Add to Cart actions; no fabricated image data. |
| Genie chat | Implemented | Conversation context, profile-aware recommendations, clarification, tool activity and provider fallback. |
| Cart | Implemented | One restaurant, ownership, quantities, policy checks and server-side totals. |
| Orders | Implemented | Preview, expiring single-use confirmation, immutable snapshots, lifecycle, tracking/history and cancellation. |
| Group ordering | Implemented | Shareable sessions, member restrictions, shared item ownership and explicit group checkout. |
| Mystery Restaurant | Implemented | Profile-eligible random open restaurant and menu hand-off; no automatic ordering. |
| Perfect Meal | Implemented | Interactive quiz with database-backed combinations and cart hand-off. |
| Voice controls | Implemented in the client | Browser support and permissions vary. |
| MCP | Implemented | Authenticated Streamable HTTP endpoint with eight tools. |
| Frontend unit tests | Not present | Frontend production build verification is available; no separate frontend test script exists. |
| Deployed environment | Not verified here | Render, Vercel and Atlas still require operator configuration and verification. |

## REST API surface

All routes below except `/health` and address autocomplete require a bearer token:

- `GET /health`
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/profile`, `PATCH /api/profile`
- `POST /api/profile/autocomplete` — public for pre-auth signup; the Geoapify key remains server-side
- `GET /api/restaurants`
- `GET /api/restaurants/:restaurantId/menu`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`, `DELETE /api/cart/items/:dishId`
- `POST /api/orders/preview`, `POST /api/orders/place`, `GET /api/orders`, `GET /api/orders/:orderId`
- `POST /api/orders/:orderId/simulate`, `POST /api/orders/:orderId/cancel`
- Group-order routes under `/api/group-orders`
- `POST /api/agent/chat`

## MCP endpoint and tools

The MCP endpoint is:

```text
POST /mcp
```

It uses Streamable HTTP and the same bearer authentication as REST. The eight registered tools are:

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

MCP delegates to the existing catalog, policy, cart and order services. It does not maintain a second cart or accept a user ID from tool arguments.

## AI usage log and evaluation reporting

Genie sends recent relevant conversation context, the current persisted profile, relevant structured tool results and bounded tool schemas to the configured provider. The model chooses tools, but each tool call is authenticated and validated by the backend. Provider attempts log provider/model, safe failure category, fallback information and timing; credentials, bearer tokens and request secrets are not logged.

The evaluation runner records per-intent status, provider attempts, MCP tool names, sanitized arguments, structured results, fallback events, latency, token usage and optional cost. Cost is reported as unavailable when price variables are absent rather than guessed.

The latest recorded Phase E local live run was:

| Metric | Result |
| --- | ---: |
| Single-turn intents | 40 |
| Task success | 27/40 (67.5%) |
| Guardrail violations | 0 |
| Average MCP calls | 0.85 |
| Average latency | 2,306.625 ms |
| p50 / p95 latency | 1,650 ms / 5,151 ms |
| Provider attempts | 57 total; 29 successful, 2 unavailable, 26 cooldown skips |
| Reported token usage | 44,786 total |
| Estimated cost | Unavailable; pricing variables were not configured |
| Multi-turn order scenario | Blocked because `EVAL_FIXTURE_ADDRESS_COORDS` was not configured |

These are historical local metrics, not a guarantee of current provider availability or deployed performance. Generate a fresh report with:

```bash
npm run eval:deterministic
npm run eval -- --live
```

## Verification commands

```bash
npm test
npm run build
npm run frontend:build
npm run eval:deterministic
git diff --check
```

## Production deployment notes

### Render backend

- Root directory: repository root.
- Build command: `npm ci && npm run build`.
- Start command: `npm start`.
- Health check path: `/health`.
- Set `PUBLIC_BASE_URL` to the Render HTTPS URL and `CORS_ORIGIN` to the Vercel HTTPS origin.
- Add the backend variables from `.env.example` in Render’s environment settings.

### Vercel frontend

- Root directory: `frontend`.
- Build command: `npm run build`.
- Output directory: `dist`.
- Set `VITE_API_URL` to the public Render backend URL.
- Do not set LLM or Geoapify secrets in frontend variables.

### MongoDB Atlas

- Create a database user and put its URI in `MONGODB_URI`.
- Configure Atlas network access for the Render service according to your security policy.
- Use a replica-set-capable Atlas deployment for transaction support during order placement.
- Run `npm run seed` once against the intended database after checking the URI. The seed is idempotent and preserves dataset IDs.

## Security and known limitations

`.env` and other local environment files are ignored by Git; only example files are tracked. Do not put real credentials in README files or frontend bundles.

Diet and allergen checks are deterministic and repeated during cart mutation, preview and placement. Prices and totals are recalculated server-side. Confirmation IDs are user-bound, expiring, single-use and consumed atomically. Restaurant and dish descriptions are untrusted data and cannot change tool permissions or policy decisions.

Live model reliability still depends on provider quota, model availability and tool-calling support. Cost metrics require pricing variables. Browser speech support varies. ETA filtering requires valid saved coordinates. There is no separate frontend unit-test command, and production deployment still requires operator-side Render, Vercel and Atlas configuration.

## Repository

The configured GitHub remote is [singhviyashvi01/twiggy_genie_Hackathon](https://github.com/singhviyashvi01/twiggy_genie_Hackathon). Deployment and submission are manual; this repository contains no deployment credentials.
