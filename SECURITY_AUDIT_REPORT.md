# Twiggy Genie — Security Audit

Audit date: 2026-12-22

## Findings

| Check | Result | Evidence |
|---|---|---|
| Secrets in Git | PASS | `git ls-files` returned only `.env.example` and `frontend/.env.example`; no `.env` file is tracked. A repository scan found no committed Mongo/API-key value. |
| Bearer authentication | PASS | `src/middleware/auth.ts` verifies the complete bearer token before setting `req.user`; agent and REST routes use it, and MCP authenticates every request. |
| MCP session isolation | PASS | `src/mcp/mcpRouter.ts` binds each session ID to the authenticated user ID and rejects another user with 403. |
| Client-controlled user IDs | PASS | MCP handlers derive identity from the verified request user; tool schemas do not accept a user ID. REST service queries use `user.id`. |
| Client-controlled pricing | PASS | Cart serialization and order snapshot re-read dish prices from MongoDB. Stored cart unit prices are not authoritative. |
| Order replay/concurrency | PASS (automated) | Confirmation consumption is an atomic conditional update inside `withTransaction`; replay and concurrent placement tests pass. |
| Policy bypass through text | PASS (automated) | Structured `diet`, `jain_friendly`, allergen and profile checks are enforced in catalog/cart/order services. Agent instructions explicitly treat descriptions as untrusted, and injection tests pass. |
| Input validation | PASS | Zod schemas protect REST/MCP inputs; invalid MCP quantity and malformed bearer tests pass without internal database details. |
| HTTP hardening | PASS | Helmet, disabled `x-powered-by`, JSON/body size limits and sanitized error responses are configured in `src/app.ts` and `src/middleware/errors.ts`. |
| CORS | PASS with deployment condition | CORS is permissive when `CORS_ORIGIN=*`, which is acceptable for bearer-only local use but must be set to the deployed frontend origin in production. |

## Gaps / residual risks

- Production Atlas connectivity, replica-set transactions, TLS and deployment secret injection were not tested in this local audit.
- MCP sessions are process-local. A multi-instance deployment needs sticky routing or shared session infrastructure.
- The live LLM provider and fallback chain were not exercised because no backend process was running during the audit. Provider logs are designed to omit request bodies and secrets, but production log retention should still be reviewed.
- The live evaluation harness reports heuristic outcomes and cannot independently prove dataset-grounded semantic correctness or LLM cost unless a live provider exposes usage and pricing is configured.

## Security conclusion

No new critical or high-severity vulnerability was reproduced in the inspected local implementation. The main release blockers are operational verification items, not an identified authorization or pricing bypass.

