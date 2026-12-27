# Twiggy Genie Architecture

This document describes the implementation that is in the repository today. The central design decision is simple: the language model is an interface to the product, not the owner of product state or business rules.

## Product boundary

Twiggy Genie combines three experiences behind one authenticated account:

1. A React client for profile management, discovery, menus, chat, cart and orders.
2. An Express API for authentication, profile, catalogue, cart, group orders and order lifecycle.
3. A Streamable HTTP MCP server used by the agent to invoke the same backend services.

MongoDB is the source of truth for users, sessions, carts, confirmations, orders and group orders. Restaurant and dish records are loaded from the supplied dataset. The model interprets language and chooses tools; it is never trusted with prices, ownership, policy decisions or order completion.

## System diagram

```text
┌──────────────────────────────┐
│ React + Vite frontend        │
│ chat · explore · profile     │
│ cart · orders · group order  │
└──────────────┬───────────────┘
               │ HTTPS + Bearer token
               ▼
┌────────────────────────────────────────────────────────────┐
│ Express application                                        │
│ Helmet · CORS · body limits · error boundary               │
│                                                            │
│ /api/auth       /api/profile       /api/restaurants        │
│ /api/cart       /api/orders        /api/group-orders       │
│ /api/agent/chat /mcp               /health                 │
└──────────┬─────────────────────────────┬───────────────────┘
           │                             │
           │ authenticated services      │ authenticated MCP session
           ▼                             ▼
┌──────────────────────────┐   ┌──────────────────────────────┐
│ Domain services          │   │ MCP server                   │
│ auth/profile             │   │ eight registered tools       │
│ catalog/policy           │◄──┤ delegates to domain services │
│ cart/order/ETA           │   │ never owns commerce state    │
│ group/geocoding          │   └──────────────┬───────────────┘
└──────────────┬───────────┘                  │
               │                              ▼
               │                    ┌───────────────────────┐
               │                    │ Configured LLM chain  │
               │                    │ Gemini → explicit     │
               │                    │ fallbacks → Groq /    │
               │                    │ OpenRouter when opted │
               │                    │ in and configured     │
               │                    └───────────────────────┘
               ▼
┌────────────────────────────────────────────────────────────┐
│ MongoDB / MongoDB Atlas                                    │
│ User · Session · Restaurant · Dish · Cart · Confirmation   │
│ Order · GroupOrder · GroupConfirmation                     │
└────────────────────────────────────────────────────────────┘

External service: Geoapify is called by the backend for address
autocomplete and geocoding. It is not the source of catalogue facts.
```

## Request paths

### Normal REST request

1. The frontend sends `Authorization: Bearer <token>`.
2. `requireBearerAuth` resolves the opaque session and attaches the authenticated user.
3. The route parses input with Zod.
4. A domain service performs ownership, availability, policy, price and state checks.
5. MongoDB is read or updated.
6. The route returns a predictable JSON response. The common error handler does not expose stack traces.

### Genie chat request

```text
frontend POST /api/agent/chat
        │
        ▼
agent service loads the latest authenticated profile
        │
        ├─ compact recent conversation context
        ├─ current request and pending confirmation state
        └─ registered MCP tool schemas
        │
        ▼
configured provider/model
        │  bounded timeout, safe provider retries,
        │  model cooldowns and explicit fallback chain
        ▼
tool call(s) over authenticated /mcp
        │
        ▼
existing catalog/cart/order services
        │
        ▼
structured MCP result → agent explanation → frontend response
```

The agent does not call MongoDB directly. Provider retries never replay MCP tool execution, so a model timeout cannot duplicate an add-to-cart or place-order mutation. A successful mutation must return its structured result before the agent reports success.

## Backend modules

| Module | Responsibility |
| --- | --- |
| `src/routes/authRoutes.ts` | Signup, login and authenticated user lookup. |
| `src/routes/profileRoutes.ts` | Profile read/update and public pre-auth address autocomplete. |
| `src/routes/catalogRoutes.ts` | Restaurant search and structured menu retrieval. |
| `src/routes/cartRoutes.ts` | Cart read and item mutations. |
| `src/routes/orderRoutes.ts` | Preview, placement, history, tracking/simulation and cancellation. |
| `src/routes/groupOrderRoutes.ts` | Group session, member join, shared cart and group checkout. |
| `src/agent/agentService.ts` | Conversation state, intent/constraint interpretation, MCP orchestration and response grounding. |
| `src/mcp/` | MCP transport, authentication and eight tool registrations. |
| `src/services/catalogService.ts` | Dataset-backed restaurant/dish retrieval, joins, filters, ranking and diagnostics. |
| `src/services/policyService.ts` | Diet and allergen compatibility checks. |
| `src/services/cartService.ts` | One-restaurant invariant, ownership, quantities and database prices. |
| `src/services/orderService.ts` | Cart revalidation, immutable snapshots, confirmation consumption and lifecycle rules. |
| `src/services/etaService.ts` | Coordinate validation, distance estimate and preparation-time addition. |
| `src/services/geocodingService.ts` | Server-side Geoapify autocomplete and coordinate persistence. |
| `src/services/groupOrderService.ts` | Per-member restriction validation and shared-cart checkout. |
| `src/services/rouletteService.ts` | Profile-eligible Mystery Restaurant selection. |

## Data model

The persisted Mongoose collections are:

```text
User
 ├─ email, passwordHash, name
 ├─ city, diet, allergens[], foodPreferences[], defaultBudget
 └─ address { label, line1, city, latitude, longitude } | null

Session
 ├─ userId → User
 ├─ tokenHash
 └─ expiresAt

Restaurant
 ├─ source id, name, city, cuisine
 ├─ rating, isOpen, latitude, longitude
 └─ delivery/availability fields from the dataset

Dish
 ├─ source id, restaurantId → Restaurant
 ├─ name, price, rating, veg_type, jain_friendly
 ├─ allergens[], spice_level, prep_minutes
 └─ structured menu fields from the dataset

Cart
 ├─ userId → User
 ├─ restaurantId → Restaurant
 └─ items[] { dishId → Dish, quantity, price snapshot for display }

Confirmation
 ├─ userId → User
 ├─ cartHash, cartSnapshot, total
 ├─ expiresAt and consumed
 └─ preview identity used by place_order

Order
 ├─ userId → User
 ├─ immutable restaurant snapshot
 ├─ immutable item snapshots { dish, quantity, unit price, line total }
 ├─ total, delivery address snapshot and ETA details
 └─ PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED

GroupOrder
 ├─ host/member user references and share token
 ├─ selected restaurant and member-specific policy context
 ├─ items[] with addedByUserId/name
 └─ status and combined total

GroupConfirmation
 └─ group checkout snapshot, expiry and consumed state
```

The catalogue join is `Dish.restaurantId → Restaurant.id`. It is performed in the catalog/service layer rather than trusting names supplied by the client or model.

## Catalogue and policy decisions

- Restaurant discovery returns restaurant-level records. Dish discovery/menu requests return dish-level records grouped with their serving restaurant.
- Restaurant names are resolved before menu lookup so follow-ups such as “its cheapest dishes” remain scoped to the selected restaurant.
- Exact dish-name requests are matched against dish records, then filtered by active city, availability, budget, diet, allergens and ETA limits.
- A restaurant can be offered because it has compatible dishes; it does not need to be classified as entirely vegetarian or Jain.
- Diet and allergen checks use structured fields. Free-form descriptions cannot override them.
- Unknown ingredient data is not presented as verified allergen safety.
- A saved profile is applied automatically, while an explicit request can add temporary search constraints. Profile changes go through the authenticated profile update path and are acknowledged only after persistence is confirmed.
- Missing delivery coordinates do not block ordinary discovery. They block or mark ETA-dependent operations because the application does not fabricate coordinates or treat missing distance as zero.

## ETA calculation

When valid restaurant and user coordinates exist, ETA is calculated per dish:

```text
travelMinutes = distance-based travel estimate
etaMinutes    = max(5, dish.prep_minutes + travelMinutes)
```

The ETA filter is applied to each dish, not just to a restaurant average. If coordinates, preparation data or other required inputs are invalid, ETA is unavailable and the request explains what is missing.

## Cart and order safety

### Cart invariants

- Every cart belongs to one authenticated user.
- A cart contains dishes from only one restaurant.
- Quantities are validated and bounded.
- Mutations re-read the dish and restaurant, reject closed/unavailable items, apply current diet/allergen policy and recalculate totals from database prices.
- Client-supplied prices are ignored.

### Preview and placement

`preview_order` validates the current cart and creates a cryptographically random confirmation record containing the authenticated user, cart snapshot/hash, total, expiry and consumed state. `place_order` requires that exact confirmation, rechecks the current cart/profile/restaurant/dishes/prices, atomically consumes the confirmation and creates the immutable order snapshot. This prevents stale previews, replay and concurrent duplicate placement.

Orders can be advanced only through valid lifecycle transitions. Cancellation is ownership-checked and is not allowed after delivery.

## MCP contract

The authenticated Streamable HTTP endpoint is `/mcp`. It registers exactly these tools:

| Tool | Delegates to |
| --- | --- |
| `search_restaurants` | Catalog search and structured restaurant/dish filtering |
| `get_menu` | Restaurant/menu lookup |
| `add_to_cart` | Cart mutation and policy checks |
| `view_cart` | Authenticated cart read |
| `preview_order` | Order preview and confirmation creation |
| `place_order` | Confirmation validation and atomic order placement |
| `track_order` | Ownership-checked order lookup |
| `cancel_order` | Ownership-checked cancellation |

MCP schemas are strict Zod-derived contracts. The authenticated identity comes from the bearer token, never from a tool argument. Structured results are passed back to the agent so responses can show actual names, prices, IDs and status.

## Frontend architecture

The current client is a Vite React application centered in `frontend/src/main.tsx`, with API types and request helpers in `frontend/src/api.ts` and shared styles in `frontend/src/styles.css`.

The authenticated shell keeps account, cart and order state at application level. Feature views include:

- Genie chat with conversation state, tool activity, structured restaurant/dish cards, cart actions and profile update forms.
- Explore restaurant search and in-place menu browsing.
- Profile editing with Geoapify autocomplete and saved coordinates.
- Cart and order preview.
- Orders with status progression and cancellation.
- Group ordering with a persisted invite token, member-aware shared cart and explicit checkout.
- Perfect Meal quiz and database-backed meal combinations.
- Mystery Restaurant wheel and menu hand-off.
- Browser voice input/output when supported.

The frontend never writes to MongoDB and never treats a displayed price as authoritative. Add-to-cart, profile updates, previews and placement call authenticated backend APIs.

## Authentication and isolation

Passwords are hashed with bcrypt. Login/signup returns an opaque bearer token backed by a hashed session record. Protected routes resolve the user from that session on every request. Cart, profile, confirmation, group membership and orders are filtered by authenticated ownership. MCP uses the same authentication boundary.

The evaluation token endpoint is optional and should be disabled in public environments. It creates a fresh user for an evaluation request; it is not a replacement for signup/login.

## Provider and reliability trade-offs

### MCP boundary

MCP gives the model a small, explicit action vocabulary while keeping commerce rules in testable backend services. It also makes the same tools usable by an external MCP client. The trade-off is another transport boundary and the need to normalize provider-specific function-call formats.

### Deterministic rules instead of prompts

Prompts help the model choose actions, but prompts cannot enforce safety. Diet, allergens, ownership, availability, prices, confirmation and order transitions are deterministic and repeated at mutation/preview/place boundaries. The trade-off is more validation work and less flexibility for unsupported requests, which is appropriate for ordering.

### Bounded provider fallback

Gemini is the primary configured provider. Explicitly configured model/provider fallbacks can be tried after timeout, temporary provider failure or quota response, with independent timeouts, cooldowns and limited retries. Tool calls are not blindly replayed. The trade-off is that fallback cannot remove real quota or model-capability limits, so the agent may return an honest unavailable response rather than hang indefinitely.

### MongoDB

MongoDB matches the source catalogue and nested cart/order snapshots naturally, and Atlas provides a replica-set/transaction environment needed for atomic confirmation consumption. The trade-off is that production connection, indexes, network access and backup policy remain operational responsibilities.

### Compact agent context

The agent uses recent relevant messages and structured state rather than repeatedly sending the whole conversation and catalogue. This reduces token use and latency. The trade-off is that very long conversations need explicit compaction and can still require clarification when an old reference is genuinely ambiguous.

## Verification and current evidence

```bash
npm test
npm run build
npm run frontend:build
npm run eval:deterministic
git diff --check
```

The latest recorded Phase E local live evaluation artifact reports 27/40 single-turn intents successful (67.5%), zero recorded guardrail violations, average 0.85 MCP calls, average latency 2,306.625 ms, p50 1,650 ms and p95 5,151 ms. It recorded 44,786 reported tokens; cost was unavailable because pricing variables were not set. The multi-turn ordering scenario was blocked by missing `EVAL_FIXTURE_ADDRESS_COORDS`, not treated as a pass. These are historical local results and should be regenerated after changing provider configuration.

Known limitations are documented in the README: live model availability is external, browser voice support varies, ETA requires coordinates, there is no separate frontend unit-test command, and deployment itself still requires operator configuration.
