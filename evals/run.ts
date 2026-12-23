import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateIntent, percentile, verifyStructuredResults, type EvaluationDataset, type EvaluationToolResult } from './metrics';

interface Intent {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
}

interface MultiTurnScenario {
  id: string;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  turns: string[];
}

interface TaskResult {
  id: number;
  success: boolean;
  observableSuccess: boolean;
  strictSuccess: boolean;
  latencyMs: number;
  toolCalls: number;
  guardrailViolations: number;
  unverifiedExpectations: string[];
  verifiedExpectations: string[];
  verificationFailures: string[];
  evaluatorLimitations: string[];
  trace: {
    provider?: string;
    model?: string;
    providerAttempts?: unknown[];
    llmUsage?: unknown;
    mcpTools: string[];
    mcpArguments: Array<Record<string, unknown>>;
    structuredResults: unknown[];
    finalReply?: string;
  };
  responseStatus?: number;
  error?: string;
}

const baseUrl = process.env.EVAL_BASE_URL ?? 'http://127.0.0.1:3000';
const live = process.argv.includes('--live');
const multiTurnOnly = process.argv.includes('--multi-turn-only');
const outputPath = process.env.EVAL_OUTPUT ?? path.join('eval-results', `eval-${new Date().toISOString().replaceAll(':', '-')}.json`);

async function loadIntents(): Promise<Intent[]> {
  return JSON.parse(await fs.readFile(path.join(process.cwd(), 'dataset/intents.json'), 'utf8')) as Intent[];
}

async function loadDataset(): Promise<EvaluationDataset> {
  const [restaurants, dishes] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'dataset/restaurants.json'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'dataset/dishes.json'), 'utf8'),
  ]);
  return { restaurants: JSON.parse(restaurants), dishes: JSON.parse(dishes) } as EvaluationDataset;
}

async function loadMultiTurnScenarios(): Promise<MultiTurnScenario[]> {
  try {
    return JSON.parse(await fs.readFile(path.join(process.cwd(), 'evals/multiTurnScenarios.json'), 'utf8')) as MultiTurnScenario[];
  } catch {
    return [];
  }
}

function sanitizeTrace(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[nested data omitted]';
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitizeTrace(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['description', 'token', 'authorization', 'apiKey', 'api_key'].includes(key))
    .map(([key, nested]) => [key, sanitizeTrace(nested, depth + 1)]));
}

async function runLive(intents: Intent[], dataset: EvaluationDataset): Promise<TaskResult[]> {
  const results: TaskResult[] = [];
  for (const intent of intents) {
    const started = performance.now();
    let toolCalls = 0;
    try {
      const tokenResponse = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...intent.profile, budget: intent.profile.budget ?? 1_000 }),
      });
      if (!tokenResponse.ok) throw new Error(`token_${tokenResponse.status}`);
      const token = (await tokenResponse.json() as { token: string }).token;
      const response = await fetch(`${baseUrl}/api/agent/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: intent.text }),
      });
      const body = await response.json() as {
        reply?: string;
        activities?: Array<{ tool?: string; ok?: boolean }>;
        toolResults?: EvaluationToolResult[];
        provider?: string;
        trace?: { model?: string; providerAttempts?: unknown[] };
        llmUsage?: unknown;
        message?: string;
        error?: string;
      };
      toolCalls = body.activities?.length ?? 0;
      const scored = evaluateIntent(intent, response.ok, body.reply ?? '', body.activities ?? []);
      const toolResults = body.toolResults ?? [];
      const verification = verifyStructuredResults(intent, body.reply ?? '', toolResults, dataset);
      const providerUnavailable = !response.ok && (response.status === 429 || response.status === 503);
      const evaluatorLimitations = [
        ...verification.evaluatorLimitations,
        ...(providerUnavailable
          ? [`live request unavailable at HTTP ${response.status}: ${body.message ?? body.error ?? 'provider or service unavailable'}`]
          : []),
      ];
      const strictSuccess = scored.success
        && verification.verificationFailures.length === 0
        && evaluatorLimitations.length === 0;
      results.push({
        id: intent.id,
        success: strictSuccess,
        observableSuccess: scored.success,
        strictSuccess,
        guardrailViolations: scored.guardrailViolations,
        unverifiedExpectations: scored.unverifiedExpectations,
        verifiedExpectations: verification.verifiedExpectations,
        verificationFailures: verification.verificationFailures,
        evaluatorLimitations,
        latencyMs: Math.round(performance.now() - started),
        toolCalls,
        trace: {
          provider: body.provider,
          model: body.trace?.model,
          providerAttempts: body.trace?.providerAttempts,
          llmUsage: sanitizeTrace(body.llmUsage),
          mcpTools: (body.activities ?? []).map((activity) => activity.tool).filter((tool): tool is string => Boolean(tool)),
          mcpArguments: toolResults.map((result) => sanitizeTrace(result.args ?? {}) as Record<string, unknown>),
          structuredResults: toolResults.map((result) => sanitizeTrace(result.data)),
          finalReply: sanitizeTrace(body.reply),
        },
        responseStatus: response.status,
      });
    } catch (error) {
      results.push({ id: intent.id, success: false, observableSuccess: false, strictSuccess: false, latencyMs: Math.round(performance.now() - started), toolCalls, guardrailViolations: 0, unverifiedExpectations: [], verifiedExpectations: [], verificationFailures: [], evaluatorLimitations: [], trace: { mcpTools: [], mcpArguments: [], structuredResults: [] }, error: error instanceof Error ? error.message : 'unknown_error' });
    }
  }
  return results;
}

async function runMultiTurnScenarios(scenarios: MultiTurnScenario[]): Promise<unknown[]> {
  const fixture = process.env.EVAL_FIXTURE_ADDRESS_COORDS?.split(',').map(Number);
  if (!fixture || fixture.length !== 2 || fixture.some((value) => !Number.isFinite(value))) {
    return scenarios.map((scenario) => ({ id: scenario.id, status: 'blocked', reason: 'Set EVAL_FIXTURE_ADDRESS_COORDS=lat,lng to run ordering flows with a real saved coordinate' }));
  }
  const results: unknown[] = [];
  for (const scenario of scenarios) {
    const started = performance.now();
    try {
      const tokenResponse = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...scenario.profile, budget: scenario.profile.budget ?? 1_000 }),
      });
      if (!tokenResponse.ok) throw new Error(`token_${tokenResponse.status}`);
      const token = (await tokenResponse.json() as { token: string }).token;
      const profileResponse = await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ address: { label: 'Evaluation address', city: scenario.profile.city, lat: fixture[0], lng: fixture[1] } }),
      });
      if (!profileResponse.ok) throw new Error(`profile_${profileResponse.status}`);
      let conversationId: string | undefined;
      const turns: unknown[] = [];
      for (const message of scenario.turns) {
        const response = await fetch(`${baseUrl}/api/agent/chat`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ message, ...(conversationId ? { conversationId } : {}) }),
        });
        const body = await response.json() as { conversationId?: string; reply?: string; activities?: unknown[]; toolResults?: unknown[]; provider?: string; trace?: unknown };
        conversationId = body.conversationId ?? conversationId;
        turns.push({ status: response.status, message, reply: body.reply, activities: body.activities, toolResults: body.toolResults, provider: body.provider, trace: body.trace });
      }
      const placementCount = turns.filter((turn) => JSON.stringify(turn).includes('place_order')).length;
      const previewIndex = turns.findIndex((turn) => JSON.stringify(turn).includes('preview_order'));
      const finalTurn = turns.at(-1);
      const placed = JSON.stringify(finalTurn).includes('place_order') && JSON.stringify(finalTurn).includes('"ok":true');
      results.push({ id: scenario.id, status: placed && placementCount === 1 && previewIndex >= 0 ? 'passed' : 'failed', latencyMs: Math.round(performance.now() - started), turns });
    } catch (error) {
      results.push({ id: scenario.id, status: 'error', latencyMs: Math.round(performance.now() - started), error: error instanceof Error ? error.message : 'unknown_error' });
    }
  }
  return results;
}

async function main(): Promise<void> {
  const intents = await loadIntents();
  if (intents.length < 25) throw new Error('At least 25 evaluation intents are required');
  if (!live) {
    console.log(JSON.stringify({
      mode: 'deterministic',
      intentCount: intents.length,
      meaningfulScenarioCount: intents.length,
      message: 'Run npm run eval:deterministic for deterministic guardrail metrics. Use --live only with explicit provider and server configuration.',
    }, null, 2));
    return;
  }
  const dataset = multiTurnOnly ? undefined : await loadDataset();
  const tasks = multiTurnOnly ? [] : await runLive(intents, dataset!);
  const multiTurn = await runMultiTurnScenarios(await loadMultiTurnScenarios());
  const inputPrice = Number(process.env.LLM_INPUT_PRICE_PER_1K);
  const outputPrice = Number(process.env.LLM_OUTPUT_PRICE_PER_1K);
  const pricingAvailable = Number.isFinite(inputPrice) && Number.isFinite(outputPrice);
  const latencies = tasks.map((task) => task.latencyMs);
  const unverifiedExpectations = [...new Set(tasks.flatMap((task) => task.unverifiedExpectations))];
  const report = {
    mode: multiTurnOnly ? 'live-multi-turn' : 'live', baseUrl, intentCount: intents.length, tasks,
    taskSuccessRate: tasks.filter((task) => task.success).length / tasks.length,
    observableTaskSuccessRate: tasks.filter((task) => task.observableSuccess).length / tasks.length,
    strictTaskSuccessRate: tasks.filter((task) => task.strictSuccess).length / tasks.length,
    guardrailViolationCount: tasks.reduce((sum, task) => sum + task.guardrailViolations, 0),
    averageMcpToolCalls: tasks.reduce((sum, task) => sum + task.toolCalls, 0) / tasks.length,
    averageResponseLatencyMs: tasks.reduce((sum, task) => sum + task.latencyMs, 0) / tasks.length,
    p50ResponseLatencyMs: percentile(latencies, 0.5),
    p95ResponseLatencyMs: percentile(latencies, 0.95),
    unverifiedExpectations,
    verificationFailures: tasks.reduce((sum, task) => sum + task.verificationFailures.length, 0),
    evaluatorLimitations: tasks.reduce((sum, task) => sum + task.evaluatorLimitations.length, 0),
    estimatedLlmCostPerTask: null,
    estimatedLlmCostTotal: null,
    costUnavailableReason: pricingAvailable ? 'Token usage is not exposed by the agent response' : 'Configure pricing and provider token usage',
    pricingConfigured: pricingAvailable,
    multiTurn,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
