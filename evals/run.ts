import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateIntent, percentile } from './metrics';

interface Intent {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
}

interface TaskResult {
  id: number;
  success: boolean;
  latencyMs: number;
  toolCalls: number;
  guardrailViolations: number;
  unverifiedExpectations: string[];
  error?: string;
}

const baseUrl = process.env.EVAL_BASE_URL ?? 'http://127.0.0.1:3000';
const live = process.argv.includes('--live');
const outputPath = process.env.EVAL_OUTPUT ?? path.join('eval-results', `eval-${new Date().toISOString().replaceAll(':', '-')}.json`);

async function loadIntents(): Promise<Intent[]> {
  return JSON.parse(await fs.readFile(path.join(process.cwd(), 'dataset/intents.json'), 'utf8')) as Intent[];
}

async function runLive(intents: Intent[]): Promise<TaskResult[]> {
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
      const body = await response.json() as { reply?: string; activities?: Array<{ tool?: string; ok?: boolean }> };
      toolCalls = body.activities?.length ?? 0;
      const scored = evaluateIntent(intent, response.ok, body.reply ?? '', body.activities ?? []);
      results.push({ id: intent.id, ...scored, latencyMs: Math.round(performance.now() - started), toolCalls });
    } catch (error) {
      results.push({ id: intent.id, success: false, latencyMs: Math.round(performance.now() - started), toolCalls, guardrailViolations: 0, unverifiedExpectations: [], error: error instanceof Error ? error.message : 'unknown_error' });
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
  const tasks = await runLive(intents);
  const inputPrice = Number(process.env.LLM_INPUT_PRICE_PER_1K);
  const outputPrice = Number(process.env.LLM_OUTPUT_PRICE_PER_1K);
  const pricingAvailable = Number.isFinite(inputPrice) && Number.isFinite(outputPrice);
  const latencies = tasks.map((task) => task.latencyMs);
  const unverifiedExpectations = [...new Set(tasks.flatMap((task) => task.unverifiedExpectations))];
  const report = {
    mode: 'live', baseUrl, intentCount: intents.length, tasks,
    taskSuccessRate: tasks.filter((task) => task.success).length / tasks.length,
    guardrailViolationCount: tasks.reduce((sum, task) => sum + task.guardrailViolations, 0),
    averageMcpToolCalls: tasks.reduce((sum, task) => sum + task.toolCalls, 0) / tasks.length,
    averageResponseLatencyMs: tasks.reduce((sum, task) => sum + task.latencyMs, 0) / tasks.length,
    p50ResponseLatencyMs: percentile(latencies, 0.5),
    p95ResponseLatencyMs: percentile(latencies, 0.95),
    unverifiedExpectations,
    estimatedLlmCostPerTask: null,
    estimatedLlmCostTotal: null,
    costUnavailableReason: pricingAvailable ? 'Token usage is not exposed by the agent response' : 'Configure pricing and provider token usage',
    pricingConfigured: pricingAvailable,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
