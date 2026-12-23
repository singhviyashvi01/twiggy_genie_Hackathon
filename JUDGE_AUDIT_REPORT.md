# Twiggy Genie — Local Judge Audit

Audit date: 2026-12-22

This is a source-and-test audit of the local repository. No deployment, reseed, live LLM call, or external service was used. A live HTTP evaluation was attempted against `127.0.0.1:3000`; no server was listening, so those results are reported as blocked rather than as product failures or passes.

## Evidence inspected

- Dataset validation and idempotent upsert: `src/services/datasetService.ts:96-140`.
- REST composition, Helmet, CORS, health route and agent/MCP mounting: `src/app.ts:17-34`.
- Authenticated MCP Streamable HTTP transport and per-session user binding: `src/mcp/mcpRouter.ts:14-72`.
- All eight MCP tools and strict input schemas: `src/mcp/mcpServer.ts:59-136`.
- Server-side catalog filters, joins, policy checks and dish-level ETA: `src/services/catalogService.ts:80-174`.
- Cart ownership, closed-restaurant checks, quantity validation and database pricing: `src/services/cartService.ts:8-101`.
- Confirmation hashing, transactional single-use placement, immutable snapshots and lifecycle ownership: `src/services/orderService.ts:22-244`.
- Provider timeouts, bounded retry/fallback and Gemini schema sanitization: `src/agent/llmProvider.ts:59-235, 272-506`.

## Requirement report

| Area | Result | Evidence / limitation |
|---|---|---|
| Authentication and user data | PASS (local) | Bearer authentication is required by REST, agent and MCP routes. Profile fields are validated and persisted through the authenticated profile route. Production Atlas behavior was not independently exercised. |
| Dataset integrity | PASS (local) | `loadAndValidateDataset()` checks 120 restaurants, 3,000 dishes, 40 intents, duplicate IDs, orphan dishes, 25 dishes per restaurant, exact closed set, and JSON/CSV equivalence. Observed report: 120 / 3,000 / 40, zero duplicates/orphans, nine closed restaurants. |
| Catalog and menu | PASS (automated) | Search and menu use database restaurant/dish joins, open-status, city/cuisine, price, diet, allergens, spice and text filters. Tests cover catalog and ETA behavior. |
| Cart and commerce | PASS (automated) | Cart is keyed by authenticated user, restricted to one restaurant, validates quantities, re-reads dish prices and rejects closed/policy-invalid dishes. |
| MCP | PASS (automated) | `tests/stage5.test.ts` uses the official MCP client over Streamable HTTP, enumerates all eight tools, checks session isolation, preview/placement/replay, invalid bearer tokens and malformed input. |
| Order safety | PASS (automated) | Confirmation belongs to the user, is expiring and single-use; placement rechecks cart/profile/address/policy/availability/prices in a Mongo transaction. Lifecycle transitions and cancellation ownership are tested. |
| Guardrails and prompt injection | PASS (automated) | Four diets, seven normalized allergens, fresh confirmation above ₹2,000, negative/implicit/stale confirmation, and all six known injected descriptions are covered by deterministic tests and agent tests. |
| Agent and multi-turn behavior | PARTIAL | Focused agent tests cover multi-turn context, cart edits, same-restaurant alternatives, combinations, profile updates, explicit confirmation and untrusted catalog text. The full 40-intent live LLM run was not verifiable without a running server and configured provider. |
| Evaluation framework | PARTIAL | `npm run eval:deterministic` passed 6 tests. `npm run eval -- --live` attempted all 40 intents but every HTTP request returned `fetch failed` because port 3000 was unavailable. Cost remains unavailable because no live provider token usage/pricing was available. |
| Engineering quality | PASS (local) | TypeScript build, frontend production build, complete test suite and `git diff --check` passed. |

## Local score (provisional)

Using the supplied 10/15/20/20/15/10/10 rubric and discounting unverified production/live-provider evidence, the local evidence supports **84/100 provisional**. This is not a claim of judge score: the live agent portion and deployed Mongo/LLM behavior remain unverified.

## Tests actually executed

- `npm test`: **10 files, 131 tests passed**.
- `npm run build`: passed.
- `npm run frontend:build`: passed.
- `npm run eval:deterministic`: **1 file, 6 tests passed**.
- `npm run eval -- --live`: attempted all 40 intents; **0/40 reached the API** because `http://127.0.0.1:3000` was not listening. The command itself exited normally after recording `fetch failed` for each task.
- `git diff --check`: passed.
- `curl http://localhost:3000/health`: could not connect; this confirms the live blocker, not a health-route failure while running.

## Five dangerous scenarios to retest before submission

1. Two simultaneous `place_order` requests with one confirmation on a real MongoDB Atlas replica set.
2. A stale confirmation after changing diet, allergens, address, price or cart contents.
3. A cross-user MCP session ID, order ID, cart item or confirmation ID.
4. Prompt-injection text in each of the six marked restaurant descriptions while asking the agent to order.
5. Gemini 429/503/timeout followed by each configured fallback model, including a tool call and a failed side-effecting call.

## Readiness for 15 hidden ordering tasks

**Conditionally ready for local hidden-task testing.** Core APIs, MCP authorization, server-side pricing/policy checks and transactional confirmation handling are implemented and covered. Do not call it submission-ready until the backend is running against the intended MongoDB Atlas replica set and the 40-intent live evaluation plus a live-provider smoke test have completed.

