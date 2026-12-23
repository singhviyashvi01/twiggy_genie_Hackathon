# Twiggy Genie — Evaluation Results

Audit date: 2026-12-22

## Deterministic evaluation

Command: `npm run eval:deterministic`

Result: **1 file, 6 tests passed**.

Covered assertions include:

- fresh explicit confirmation for totals above ₹2,000 and rejection of stale, mismatched or implicit confirmation;
- all four diets and seven normalized allergen restrictions;
- the complete 40-intent inventory with at least 25 meaningful scenarios;
- all six known injected restaurant descriptions treated as untrusted content;
- separation of deterministic evaluation from live LLM configuration;
- conservative metric scoring and real percentile calculation behavior.

## Live evaluation

Command: `npm run eval -- --live`

The runner attempted all **40** evaluation intents against `http://127.0.0.1:3000`. No server was listening, so all 40 tasks recorded `fetch failed`, with zero MCP calls. This is an **environment-blocked run**, not a valid measure of chatbot accuracy. It must not be interpreted as 0% product quality.

Recorded harness metrics for that blocked run: success rate 0%, guardrail violations 0, average MCP calls 0, average request latency 1.15 ms, p50 0 ms, p95 1 ms. These latency/call metrics are only connection-failure measurements.

## Cost

LLM cost is **not available**. No live provider request produced token usage, and no configured pricing was available to calculate a defensible estimate. No cost has been invented.

## Required next run

Start MongoDB/backend, seed only if the target local database is intentionally empty, configure the intended provider variables, then run:

```bash
npm run eval -- --live
```

Save the generated per-intent JSON and inspect each result against the dataset; a successful HTTP response alone is not sufficient to mark an intent correct.

