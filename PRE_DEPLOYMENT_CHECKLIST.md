# Twiggy Genie — Pre-Deployment Checklist

## Completed locally

- [x] Dataset validator passes the 120/3,000/40 integrity contract.
- [x] Full backend test suite passes: 10 files, 131 tests.
- [x] TypeScript backend build passes.
- [x] Frontend production build passes.
- [x] Deterministic guardrail evaluation passes: 6 tests.
- [x] `git diff --check` passes.
- [x] `.env` is ignored and no `.env` credentials are tracked.

## Required before deployment

- [ ] Set a production `MONGODB_URI` and `MONGODB_DB_NAME`; verify MongoDB Atlas is a replica set suitable for transactions.
- [ ] Set a random `SESSION_SECRET` of at least 32 characters and production TTLs.
- [ ] Set `NODE_ENV=production`, `CORS_ORIGIN` to the exact frontend origin, and `PORT` supplied by the host.
- [ ] Keep all LLM, Geoapify and MongoDB credentials in the host secret manager; never put them in frontend variables or Git.
- [ ] Configure at least one intended LLM provider and explicitly configured fallback model IDs. Confirm model tool-calling support and provider quotas.
- [ ] Configure `GEOAPIFY_API_KEY` if address autocomplete/geocoding is required.
- [ ] Start the backend and verify `GET /health` returns 200.
- [ ] Seed the target database once through the controlled deployment process only if it is empty; verify the seed output and do not reseed a populated production database casually.
- [ ] Run the complete live 40-intent evaluation against the running backend and review every per-intent result for database-grounded correctness.
- [ ] Run a live-provider smoke test covering search, menu, cart, preview, explicit confirmation, placement, tracking and cancellation.
- [ ] Verify two-user isolation, confirmation replay rejection, and transaction behavior against Atlas.
- [ ] Build and serve the frontend with its backend API URL; test desktop/mobile layout and chat/profile synchronization.
- [ ] Review logs for secret/token leakage and configure retention/alerting.

## Local commands

```bash
npm test
npm run build
npm run frontend:build
npm run eval:deterministic
npm run dev
# in another terminal, once the backend is healthy:
npm run eval -- --live
```

Deployment remains **not verified** by this audit because no deployment was performed and no backend process was running for the live HTTP evaluation.

