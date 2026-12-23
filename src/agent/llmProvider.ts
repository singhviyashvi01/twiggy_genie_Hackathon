import { env } from '../config/env';
import { AppError } from '../errors/AppError';

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string; thought_signature?: string; thoughtSignature?: string } }>;
}

export interface AgentTool {
  type: 'function';
  function: { name: string; description?: string; parameters: unknown };
}

export interface ProviderAttempt {
  provider?: string;
  model?: string;
  outcome: 'success' | 'unavailable' | 'cooldown';
  reason?: string;
}

export interface AgentCompletion {
  message: AgentMessage;
  provider?: string;
  model?: string;
  providerAttempts?: ProviderAttempt[];
  usage?: AgentUsage;
}

export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  apiCalls?: number;
}

export interface LlmProvider {
  readonly configured: boolean;
  readonly name?: string;
  readonly model?: string;
  complete(messages: AgentMessage[], tools: AgentTool[]): Promise<AgentCompletion>;
}

class ProviderUnavailableError extends AppError {
  constructor(message: string, readonly cooldownMs?: number) {
    super(503, 'AgentUnavailable', message);
  }
}

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function providerError(status?: number, detail?: string, secret?: string, cooldownMs?: number): AppError {
  const suffix = status ? ` (HTTP ${status})` : '';
  const safeDetail = detail
    ?.replace(secret ? secret : /$^/, '[redacted]')
    .replace(/\s+/g, ' ').trim().slice(0, 240);
  return new ProviderUnavailableError(`The AI agent provider is unavailable${suffix}${safeDetail ? `: ${safeDetail}` : ''}`, cooldownMs);
}

function parseProviderError(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const error = (payload as { error?: { message?: unknown } }).error;
  return typeof error?.message === 'string' ? error.message : undefined;
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function retryDelayMs(retryAfter: number | undefined, retryNumber: number, baseMs: number): number {
  if (retryAfter !== undefined) return retryAfter;
  if (baseMs === 0) return 0;
  const exponential = Math.min(baseMs * (2 ** (retryNumber - 1)), 10_000);
  return Math.round(exponential * (0.5 + Math.random() * 0.5));
}

function cooldownForResponse(status: number, retryAfter: number | undefined): number | undefined {
  // A 429 applies to this model only. If the provider gives no Retry-After,
  // advance immediately to the next configured model and keep this model out
  // of the next request briefly, rather than retrying it repeatedly.
  if (status === 429) return retryAfter ?? 1_000;
  return retryAfter;
}

function quotaCooldownMs(detail: string | undefined, retryAfter: number | undefined): number | undefined {
  if (!detail || !/(?:daily|free-models-per-day|quota|exceeded your current quota)/i.test(detail)) return undefined;
  // A daily quota must not be probed again on every chat request. Keep the
  // model out of the chain for the configured window while allowing another
  // provider/model to serve the request.
  const configured = env.LLM_QUOTA_COOLDOWN_MS;
  return Math.max(retryAfter ?? 0, configured);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logProviderEvent(event: Record<string, unknown>): void {
  // Deliberately log only provider metadata and sanitized upstream messages.
  // Never include request bodies, bearer tokens or API keys.
  console.warn(JSON.stringify({ event: 'llm_provider', ...event }));
}

function safeProviderDetail(detail: string | undefined, secret: string | undefined): string | undefined {
  if (!detail) return undefined;
  return detail
    .replace(secret ?? /$^/, '[redacted]')
    .replace(/((?:api[_-]?key|token|secret|authorization)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
}

function normalizeCompatibleToolCalls(message: AgentMessage, tools: AgentTool[]): AgentMessage {
  if (!message.tool_calls?.length) return message;
  const knownNames = new Set(tools.map((tool) => tool.function.name));
  const orderedNames = [...knownNames].sort((left, right) => right.length - left.length);
  return {
    ...message,
    tool_calls: message.tool_calls.map((call) => {
      const rawName = call.function.name;
      if (knownNames.has(rawName)) return call;
      // Some Groq-compatible models append an internal channel marker, e.g.
      // `get_menu<|channel|>commentary`. Match only a registered name at the
      // beginning and preserve the original arguments unchanged.
      const normalizedName = orderedNames.find((name) => {
        if (!rawName.startsWith(name)) return false;
        const suffix = rawName.slice(name.length);
        return suffix.length > 0 && /^(?:<\||\s|\()/u.test(suffix);
      });
      return normalizedName
        ? { ...call, function: { ...call.function, name: normalizedName } }
        : call;
    }),
  };
}

function openAiCompatibleMessages(messages: AgentMessage[]): AgentMessage[] {
  // Gemini thought signatures belong to Gemini's native Part format. Do not
  // leak that provider-specific metadata into Groq/OpenRouter chat requests;
  // retain the tool name and arguments so fallback models keep the same
  // conversation state without receiving an invalid message shape.
  return messages.map((message) => message.tool_calls?.length
    ? {
      ...message,
      tool_calls: message.tool_calls.map((call) => ({
        ...call,
        function: { name: call.function.name, arguments: call.function.arguments },
      })),
    }
    : message);
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly configured: boolean;
  readonly name: string = 'openai-compatible';
  private readonly endpoint: string;

  constructor(
    private readonly apiKey = env.LLM_API_KEY,
    readonly model = env.LLM_MODEL,
    baseUrl = env.LLM_BASE_URL,
    private readonly timeoutMs = env.LLM_TIMEOUT_MS,
    private readonly maxRetries = env.LLM_MAX_RETRIES,
    private readonly retryBaseMs = env.LLM_RETRY_BASE_MS,
    private readonly maxOutputTokens = env.LLM_MAX_OUTPUT_TOKENS,
  ) {
    this.configured = Boolean(apiKey);
    this.endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  }

  async complete(messages: AgentMessage[], tools: AgentTool[]): Promise<AgentCompletion> {
    if (!this.configured) {
      throw new AppError(503, 'AgentUnavailable', 'The AI agent provider is not configured');
    }
    const deadline = Date.now() + this.timeoutMs;
    const requestBody = JSON.stringify({ model: this.model, messages: openAiCompatibleMessages(messages), tools, tool_choice: 'auto', max_tokens: this.maxOutputTokens });
    for (let retryNumber = 0; ; retryNumber += 1) {
      const started = Date.now();
      const controller = new AbortController();
      const remainingMs = deadline - started;
      if (remainingMs <= 0) throw providerError(undefined, 'request timed out', this.apiKey);
      const timeout = setTimeout(() => controller.abort(), remainingMs);
      try {
        const response = await fetch(this.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
          body: requestBody,
          signal: controller.signal,
        });
        if (!response.ok) {
          let detail: string | undefined;
          try { detail = parseProviderError(await response.json()); } catch { /* keep provider errors safe */ }
          const retryable = (response.status === 429 || response.status === 503)
            && !((this.name === 'groq' || this.name === 'openrouter') && response.status === 429);
          const retryAfter = retryAfterMs(response);
          logProviderEvent({ provider: this.name, model: this.model, status: response.status, retryable, retryNumber, retryAfterMs: retryAfter, durationMs: Date.now() - started, detail: safeProviderDetail(detail, this.apiKey) });
          if (retryable && retryNumber < this.maxRetries) {
            const delay = retryDelayMs(retryAfter, retryNumber + 1, this.retryBaseMs);
            if (Date.now() + delay >= deadline) throw providerError(response.status, detail, this.apiKey, cooldownForResponse(response.status, retryAfter));
            await sleep(delay);
            continue;
          }
          throw providerError(response.status, detail, this.apiKey, quotaCooldownMs(detail, retryAfter) ?? cooldownForResponse(response.status, retryAfter));
        }
        const payload = await response.json() as { choices?: Array<{ message?: AgentMessage }>; usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } };
        const message = payload.choices?.[0]?.message;
        if (!message || (message.content == null && !message.tool_calls?.length)) {
          throw new AppError(503, 'AgentUnavailable', 'The AI agent returned no usable response');
        }
        logProviderEvent({ provider: this.name, model: this.model, status: response.status, retryNumber, durationMs: Date.now() - started, usage: payload.usage ? {
          inputTokens: payload.usage.prompt_tokens,
          outputTokens: payload.usage.completion_tokens,
          totalTokens: payload.usage.total_tokens,
        } : undefined });
        return {
          message: normalizeCompatibleToolCalls(message, tools),
          provider: this.name,
          model: this.model,
          usage: payload.usage ? {
            inputTokens: payload.usage.prompt_tokens,
            outputTokens: payload.usage.completion_tokens,
            totalTokens: payload.usage.total_tokens,
            apiCalls: retryNumber + 1,
          } : undefined,
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        const timedOut = error instanceof Error && error.name === 'AbortError';
        logProviderEvent({ provider: this.name, model: this.model, status: null, retryNumber, durationMs: Date.now() - started, error: timedOut ? 'request timed out' : 'request failed' });
        throw providerError(undefined, timedOut ? 'request timed out' : undefined, this.apiKey);
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}

interface GeminiPart {
  text?: string;
  thoughtSignature?: string;
  thought_signature?: string;
  functionCall?: { name?: string; args?: Record<string, unknown>; thoughtSignature?: string; thought_signature?: string };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

// Gemini's `parameters` field accepts its Schema subset, not an arbitrary
// JSON Schema document. MCP/Zod schemas include JSON Schema metadata such as
// `$schema` and `additionalProperties`, which Gemini rejects as unknown fields.
// Keep the documented Gemini Schema fields and recurse through every nested
// object/array so nested properties cannot reintroduce unsupported keywords.
const GEMINI_SCHEMA_FIELDS = new Set([
  'type', 'format', 'title', 'description', 'nullable', 'enum', 'items',
  'maxItems', 'minItems', 'properties', 'required', 'minProperties',
  'maxProperties', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern',
  'example', 'anyOf', 'propertyOrdering', 'default',
]);

export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!GEMINI_SCHEMA_FIELDS.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      sanitized[key] = Object.fromEntries(Object.entries(value).map(([propertyName, propertySchema]) => [propertyName, toGeminiSchema(propertySchema)]));
    } else if (key === 'example' || key === 'default') {
      // These are literal values, not nested schema documents.
      sanitized[key] = value;
    } else {
      sanitized[key] = toGeminiSchema(value);
    }
  }
  return sanitized;
}

function geminiContents(messages: AgentMessage[]): { systemInstruction?: { parts: Array<{ text: string }> }; contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> } {
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content ?? '').filter(Boolean).join('\n');
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'tool') {
      const previous = contents.at(-1);
      const response = (() => {
        try { return JSON.parse(message.content ?? '{}') as Record<string, unknown>; } catch { return { text: message.content ?? '' }; }
      })();
      const part: GeminiPart = { functionResponse: { name: message.name ?? message.tool_call_id ?? 'tool', response } };
      if (previous?.role === 'user' && previous.parts.every((item) => item.functionResponse)) previous.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts: GeminiPart[] = [];
    if (message.content) parts.push({ text: message.content });
    for (const call of message.tool_calls ?? []) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(call.function.arguments) as Record<string, unknown>; } catch { /* model output is validated by the agent loop */ }
      const thoughtSignature = call.function.thought_signature ?? call.function.thoughtSignature;
      // GenerateContent attaches this metadata to the Part, not to the
      // nested functionCall object. SDKs commonly expose the same field as
      // `thoughtSignature`; preserve it on the REST wire object unchanged.
      parts.push({ functionCall: { name: call.function.name, args }, ...(thoughtSignature ? { thoughtSignature } : {}) });
    }
    if (parts.length) contents.push({ role, parts });
  }
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  };
}

export class GeminiProvider implements LlmProvider {
  readonly configured: boolean;
  readonly name = 'gemini';
  private readonly endpoint: string;

  constructor(
    private readonly apiKey = env.GEMINI_API_KEY || env.LLM_API_KEY,
    readonly model = env.LLM_MODEL,
    baseUrl = env.LLM_BASE_URL,
    private readonly timeoutMs = env.GEMINI_TIMEOUT_MS,
    private readonly maxRetries = env.LLM_MAX_RETRIES,
    private readonly retryBaseMs = env.LLM_RETRY_BASE_MS,
    private readonly maxOutputTokens = env.LLM_MAX_OUTPUT_TOKENS,
  ) {
    this.configured = Boolean(apiKey);
    // LLM_BASE_URL historically defaulted to OpenAI. Keep that default usable
    // when switching only LLM_PROVIDER to gemini, while still allowing an
    // explicit Gemini-compatible base URL.
    const selectedBase = baseUrl === 'https://api.openai.com/v1' ? GEMINI_API_BASE_URL : baseUrl;
    this.endpoint = `${selectedBase.replace(/\/$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
  }

  async complete(messages: AgentMessage[], tools: AgentTool[]): Promise<AgentCompletion> {
    if (!this.configured) throw new AppError(503, 'AgentUnavailable', 'The AI agent provider is not configured');
    const requestBody = JSON.stringify({
      ...geminiContents(messages),
      generationConfig: { maxOutputTokens: this.maxOutputTokens },
      ...(tools.length ? { tools: [{ functionDeclarations: tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: toGeminiSchema(tool.function.parameters),
      })) }] } : {}),
    });
    const deadline = Date.now() + this.timeoutMs;
    for (let retryNumber = 0; ; retryNumber += 1) {
      const started = Date.now();
      const controller = new AbortController();
      const remainingMs = deadline - started;
      if (remainingMs <= 0) throw providerError(undefined, 'request timed out', this.apiKey);
      const timeout = setTimeout(() => controller.abort(), remainingMs);
      try {
        const response = await fetch(this.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey! },
          body: requestBody,
          signal: controller.signal,
        });
        let payload: { candidates?: Array<{ content?: { parts?: GeminiPart[] } }>; error?: { message?: string }; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } };
        try { payload = await response.json() as typeof payload; } catch { payload = {}; }
        // Gemini quota/rate-limit responses must immediately move to the
        // fallback chain. Only transient 503 responses are retried here.
        const retryable = response.status === 503;
        if (!response.ok) {
          const retryAfter = retryAfterMs(response);
          logProviderEvent({ provider: this.name, model: this.model, status: response.status, retryable, retryNumber, retryAfterMs: retryAfter, durationMs: Date.now() - started, detail: safeProviderDetail(payload.error?.message, this.apiKey) });
          if (retryable && retryNumber < this.maxRetries) {
            const delay = retryDelayMs(retryAfter, retryNumber + 1, this.retryBaseMs);
            if (Date.now() + delay >= deadline) throw providerError(response.status, payload.error?.message, this.apiKey, cooldownForResponse(response.status, retryAfter));
            await sleep(delay);
            continue;
          }
          throw providerError(response.status, payload.error?.message, this.apiKey, quotaCooldownMs(payload.error?.message, retryAfter) ?? cooldownForResponse(response.status, retryAfter));
        }
        const parts = payload.candidates?.[0]?.content?.parts ?? [];
        const text = parts.filter((part) => typeof part.text === 'string').map((part) => part.text).join('') || null;
        const toolCalls = parts.flatMap((part, index) => part.functionCall?.name ? [{
          id: `gemini_call_${index}`,
          type: 'function' as const,
          function: {
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {}),
            ...((part.functionCall.thoughtSignature ?? part.functionCall.thought_signature ?? part.thoughtSignature ?? part.thought_signature)
              ? { thoughtSignature: part.functionCall.thoughtSignature ?? part.functionCall.thought_signature ?? part.thoughtSignature ?? part.thought_signature }
              : {}),
          },
        }] : []);
        if (text == null && toolCalls.length === 0) throw providerError(undefined, 'The model returned no usable response');
        logProviderEvent({ provider: this.name, model: this.model, status: response.status, retryNumber, durationMs: Date.now() - started, usage: payload.usageMetadata ? {
          inputTokens: payload.usageMetadata.promptTokenCount,
          outputTokens: payload.usageMetadata.candidatesTokenCount,
          totalTokens: payload.usageMetadata.totalTokenCount,
        } : undefined });
        return {
          message: { role: 'assistant', content: text, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
          provider: this.name,
          model: this.model,
          usage: payload.usageMetadata ? {
            inputTokens: payload.usageMetadata.promptTokenCount,
            outputTokens: payload.usageMetadata.candidatesTokenCount,
            totalTokens: payload.usageMetadata.totalTokenCount,
            apiCalls: retryNumber + 1,
          } : undefined,
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        logProviderEvent({ provider: this.name, model: this.model, status: null, retryNumber, durationMs: Date.now() - started, error: error instanceof Error && error.name === 'AbortError' ? 'request timed out' : 'request failed' });
        throw providerError(undefined, error instanceof Error && error.name === 'AbortError' ? 'request timed out' : undefined);
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}

export class GroqProvider extends OpenAiCompatibleProvider {
  override readonly name = 'groq';

  constructor(
    apiKey = env.GROQ_API_KEY,
    model = env.GROQ_MODEL,
    baseUrl = env.GROQ_BASE_URL,
    timeoutMs = env.GROQ_TIMEOUT_MS,
    maxRetries = env.LLM_MAX_RETRIES,
    retryBaseMs = env.LLM_RETRY_BASE_MS,
    maxOutputTokens = env.LLM_MAX_OUTPUT_TOKENS,
  ) {
    super(apiKey, model, baseUrl, timeoutMs, maxRetries, retryBaseMs, maxOutputTokens);
  }
}

export class OpenRouterProvider extends OpenAiCompatibleProvider {
  override readonly name = 'openrouter';
  override readonly configured: boolean;

  constructor(
    apiKey = env.OPENROUTER_API_KEY || env.OPEN_ROUTER_API_KEY,
    model = env.OPENROUTER_MODEL ?? '',
    baseUrl = env.OPENROUTER_BASE_URL,
    timeoutMs = env.OPENROUTER_TIMEOUT_MS,
    maxRetries = env.LLM_MAX_RETRIES,
    retryBaseMs = env.LLM_RETRY_BASE_MS,
    maxOutputTokens = env.LLM_MAX_OUTPUT_TOKENS,
  ) {
    super(apiKey, model, baseUrl, timeoutMs, maxRetries, retryBaseMs, maxOutputTokens);
    this.configured = Boolean(apiKey && model);
  }
}

export class FallbackLlmProvider implements LlmProvider {
  readonly configured: boolean;
  readonly name: string;
  private readonly unavailableUntil = new Map<LlmProvider, number>();
  private readonly providers: LlmProvider[];

  constructor(
    providers: LlmProvider | LlmProvider[],
    fallback?: LlmProvider,
    private readonly primaryCooldownMs = env.LLM_PRIMARY_COOLDOWN_MS,
  ) {
    this.providers = Array.isArray(providers) ? providers : [providers, ...(fallback ? [fallback] : [])];
    this.configured = this.providers.some((provider) => provider.configured);
    this.name = this.providers.map((provider) => provider.name ?? 'provider').join('->');
  }

  async complete(messages: AgentMessage[], tools: AgentTool[]): Promise<AgentCompletion> {
    let attempted = false;
    let lastError: unknown;
    const providerAttempts: ProviderAttempt[] = [];
    for (let index = 0; index < this.providers.length; index += 1) {
      const provider = this.providers[index];
      if (!provider.configured) continue;
      attempted = true;
      const unavailableUntil = this.unavailableUntil.get(provider) ?? 0;
      if (Date.now() < unavailableUntil) {
        providerAttempts.push({ provider: provider.name, model: provider.model, outcome: 'cooldown', reason: 'cooldown active' });
        logProviderEvent({ provider: provider.name, model: provider.model, fallback: this.providers[index + 1]?.name ?? null, fallbackModel: this.providers[index + 1]?.model, reason: 'cooldown active', cooldownMs: unavailableUntil - Date.now() });
        continue;
      }
      try {
        const completion = await provider.complete(messages, tools);
        return {
          ...completion,
          providerAttempts: [
            ...providerAttempts,
            ...(completion.providerAttempts ?? []),
            { provider: provider.name, model: provider.model, outcome: 'success' },
          ],
        };
      } catch (error) {
        lastError = error;
        if (!(error instanceof AppError) || error.code !== 'AgentUnavailable') throw error;
        const cooldown = error instanceof ProviderUnavailableError && error.cooldownMs !== undefined
          ? error.cooldownMs
          : this.primaryCooldownMs;
        this.unavailableUntil.set(provider, Date.now() + cooldown);
        providerAttempts.push({
          provider: provider.name,
          model: provider.model,
          outcome: 'unavailable',
          reason: error instanceof Error ? error.message.slice(0, 160) : 'provider unavailable',
        });
        const next = this.providers[index + 1];
        logProviderEvent({
          provider: provider.name,
          model: provider.model,
          fallback: next?.name ?? null,
          fallbackModel: next?.model,
          reason: 'provider unavailable',
          failure: error.message.slice(0, 180),
          cooldownMs: cooldown,
        });
      }
    }
    if (lastError) throw lastError;
    if (!attempted) throw new AppError(503, 'AgentUnavailable', 'No configured AI provider is available');
    throw new AppError(503, 'AgentUnavailable', 'All configured AI providers are unavailable');
  }
}

function providerFromChainEntry(entry: string): LlmProvider | undefined {
  const separator = entry.indexOf(':');
  if (separator <= 0 || separator === entry.length - 1) return undefined;
  const provider = entry.slice(0, separator).trim().toLowerCase();
  const model = entry.slice(separator + 1).trim();
  if (!model) return undefined;
  if (provider === 'gemini') return new GeminiProvider(env.GEMINI_API_KEY || env.LLM_API_KEY, model, undefined, env.GEMINI_TIMEOUT_MS, env.LLM_MAX_RETRIES, env.LLM_RETRY_BASE_MS);
  if (provider === 'groq') return new GroqProvider(env.GROQ_API_KEY, model, env.GROQ_BASE_URL, env.GROQ_TIMEOUT_MS, env.LLM_MAX_RETRIES, env.LLM_RETRY_BASE_MS);
  if (provider === 'openrouter') return new OpenRouterProvider(env.OPENROUTER_API_KEY || env.OPEN_ROUTER_API_KEY, model, env.OPENROUTER_BASE_URL, env.OPENROUTER_TIMEOUT_MS, env.LLM_MAX_RETRIES, env.LLM_RETRY_BASE_MS);
  return undefined;
}

function configuredModelList(...values: Array<string | undefined>): string[] {
  return values.flatMap((value) => value ? value.split(',') : [])
    .map((value) => value.trim())
    .filter(Boolean);
}

function configuredFallbackProviders(excludeModel?: string): LlmProvider[] {
  // The order is deliberate: Gemini models, then Groq models, then OpenRouter
  // models, followed by any explicitly ordered provider:model entries.
  const entries = [
    ...configuredModelList(env.GEMINI_FALLBACK_MODELS, env.GEMINI_FALLBACK_MODEL, env.GEMINI_FALLBACK_MODEL_2, env.GEMINI_FALLBACK_MODEL_3).map((model) => `gemini:${model}`),
    `groq:${env.GROQ_MODEL}`,
    ...configuredModelList(env.GROQ_FALLBACK_MODELS, env.GROQ_FALLBACK_MODEL, env.GROQ_FALLBACK_MODEL_2).map((model) => `groq:${model}`),
    ...(env.OPENROUTER_MODEL ? [`openrouter:${env.OPENROUTER_MODEL}`] : []),
    ...configuredModelList(env.OPENROUTER_FALLBACK_MODELS, env.OPENROUTER_FALLBACK_MODEL, env.OPENROUTER_FALLBACK_MODEL_2, env.OPENROUTER_FALLBACK_MODEL_3).map((model) => `openrouter:${model}`),
    ...env.LLM_FALLBACK_CHAIN.split(','),
  ];
  const seen = new Set<string>();
  return entries
    .map((entry) => providerFromChainEntry(entry.trim()))
    .filter((provider): provider is LlmProvider => {
      if (!provider || provider.model === excludeModel || !supportsToolCalling(provider.model ?? '') || seen.has(`${provider.name}:${provider.model}`)) return false;
      seen.add(`${provider.name}:${provider.model}`);
      return true;
    });
}

function supportsToolCalling(model: string): boolean {
  // These model families are transcription, embedding, image, moderation or
  // safety-only endpoints. They cannot reliably accept the complete MCP
  // function schema and must never be selected as an ordering fallback.
  return !/(?:whisper|transcrib|embed|rerank|prompt[-_ ]?guard|safeguard|image|tts)/i.test(model);
}

export function createLlmProvider(): LlmProvider {
  if (env.LLM_PROVIDER.toLowerCase() === 'gemini') {
    return new FallbackLlmProvider([new GeminiProvider(), ...configuredFallbackProviders(env.LLM_MODEL)]);
  }
  if (env.LLM_PROVIDER.toLowerCase() === 'groq') {
    return new FallbackLlmProvider([new GroqProvider(), ...configuredFallbackProviders(env.GROQ_MODEL)]);
  }
  if (env.LLM_PROVIDER.toLowerCase() === 'openrouter') {
    return new FallbackLlmProvider([new OpenRouterProvider(), ...configuredFallbackProviders(env.OPENROUTER_MODEL)]);
  }
  return new OpenAiCompatibleProvider();
}
