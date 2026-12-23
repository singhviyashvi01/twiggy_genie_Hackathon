import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createMcpServer } from '../src/mcp/mcpServer';
import { AppError } from '../src/errors/AppError';
import { FallbackLlmProvider, GeminiProvider, GroqProvider, OpenRouterProvider, type AgentMessage, type AgentTool } from '../src/agent/llmProvider';

const tools: AgentTool[] = [{
  type: 'function',
  function: { name: 'search_restaurants', description: 'Find restaurants', parameters: { type: 'object', properties: {} } },
}];

afterEach(() => vi.unstubAllGlobals());

describe('Gemini provider adapter', () => {
  it('sanitizes all eight actual MCP schemas recursively for Gemini and preserves tool translation', async () => {
    const mcpServer: any = createMcpServer({ id: 'u', email: 'e', diet: 'veg', allergens: [], city: 'Mumbai', defaultBudget: 500 });
    const actualTools: AgentTool[] = Object.entries(mcpServer._registeredTools).map(([name, tool]: [string, any]) => ({
      type: 'function',
      function: { name, description: tool.description, parameters: z.toJSONSchema(tool.inputSchema) },
    }));
    expect(actualTools).toHaveLength(8);
    const searchSchema = actualTools.find((tool) => tool.function.name === 'search_restaurants')?.function.parameters as any;
    expect(searchSchema.properties.max_spice).toBeDefined();

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 2 } } }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', 'https://generativelanguage.googleapis.com/v1beta', 5000);
    const completion = await provider.complete([{ role: 'user', content: 'Add two dishes' }], actualTools);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const unsupported = new Set(['$schema', 'additionalProperties']);
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (!value || typeof value !== 'object') return;
      for (const [key, nested] of Object.entries(value)) {
        expect(unsupported.has(key)).toBe(false);
        visit(nested);
      }
    };
    body.tools[0].functionDeclarations.forEach((tool: any) => visit(tool.parameters));
    expect(body.tools[0].functionDeclarations.map((tool: any) => tool.name).sort()).toEqual([
      'add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart',
    ]);
    expect(body.tools[0].functionDeclarations.find((tool: any) => tool.name === 'get_menu').parameters.properties.diet.enum)
      .toEqual(['veg', 'jain', 'eggetarian', 'nonveg']);
    expect(completion.message.tool_calls?.[0].function.name).toBe('add_to_cart');
    expect(JSON.parse(completion.message.tool_calls?.[0].function.arguments ?? '{}')).toEqual({ dish_id: 'D0001', quantity: 2 });
  });

  it('uses Gemini native authentication and translates a function call for MCP', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { name: 'search_restaurants', args: { city: 'Mumbai' } } }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 7, totalTokenCount: 19 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com/v1beta', 5000);
    const messages: AgentMessage[] = [
      { role: 'system', content: 'Use tools for catalog facts.' },
      { role: 'user', content: 'Find food in Mumbai' },
    ];

    const completion = await provider.complete(messages, tools);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('secret-test-key');
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
    const body = JSON.parse(String(init?.body));
    expect(body.systemInstruction.parts[0].text).toContain('Use tools');
    expect(body.tools[0].functionDeclarations[0].name).toBe('search_restaurants');
    expect(body.generationConfig.maxOutputTokens).toBeGreaterThan(0);
    expect(completion.message.tool_calls?.[0].function.name).toBe('search_restaurants');
    expect(completion.usage).toMatchObject({ inputTokens: 12, outputTokens: 7, totalTokens: 19, apiCalls: 1 });
    expect(JSON.parse(completion.message.tool_calls?.[0].function.arguments ?? '{}')).toEqual({ city: 'Mumbai' });
  });

  it('preserves Gemini thought signatures across the next tool turn', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ functionCall: {
          name: 'search_restaurants', args: { city: 'Mumbai' }, thoughtSignature: 'sig-123',
        } }] } }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Here are the verified results.' }] } }],
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', 'https://generativelanguage.googleapis.com/v1beta', 5000);
    const first = await provider.complete([{ role: 'user', content: 'Find food in Mumbai' }], tools);
    await provider.complete([
      { role: 'user', content: 'Find food in Mumbai' },
      first.message,
      { role: 'tool', name: 'search_restaurants', tool_call_id: 'gemini_call_0', content: '{"restaurants":[]}' },
    ], tools);
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    const modelParts = secondBody.contents.find((entry: any) => entry.role === 'model').parts;
    expect(modelParts[0].thoughtSignature).toBe('sig-123');
  });

  it('supports the legacy OpenAI base default without sending Gemini requests to OpenAI', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-2.0-flash', 'https://api.openai.com/v1', 5000);
    await provider.complete([{ role: 'user', content: 'Hello' }], []);
    expect(fetchMock.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent');
  });

  it('returns a safe diagnostic for Gemini HTTP errors without exposing credentials', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'Model is not found for generateContent; key=secret-test-key' },
    }), { status: 404 })));
    const provider = new GeminiProvider('secret-test-key', 'gemini-2.0-flash', undefined, 5000);
    await expect(provider.complete([{ role: 'user', content: 'Hello' }], [])).rejects.toMatchObject({
      code: 'AgentUnavailable',
      message: expect.stringContaining('HTTP 404'),
    });
    await expect(provider.complete([{ role: 'user', content: 'Hello' }], [])).rejects.not.toThrow('secret-test-key');
  });

  it('does not log provider credentials when upstream details contain them', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'quota key=secret-test-key token=secret-token' },
    }), { status: 503 })));
    const provider = new GeminiProvider('secret-test-key', 'gemini-2.0-flash', undefined, 5000, 0, 0);
    await expect(provider.complete([{ role: 'user', content: 'Hello' }], [])).rejects.toMatchObject({ code: 'AgentUnavailable' });
    expect(warning.mock.calls.flat().join(' ')).not.toContain('secret-test-key');
    expect(warning.mock.calls.flat().join(' ')).not.toContain('secret-token');
    warning.mockRestore();
  });

  it('retries only transient Gemini responses and succeeds within the retry budget', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Ready' }] } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', undefined, 5000, 2, 0);
    const result = await provider.complete([{ role: 'user', content: 'Hello' }], []);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.message.content).toBe('Ready');
  });

  it('stops after bounded retry exhaustion for repeated Gemini 503 responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503, headers: { 'retry-after': '0' } }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', undefined, 5000, 2, 0);
    await expect(provider.complete([{ role: 'user', content: 'Hello' }], [])).rejects.toMatchObject({ code: 'AgentUnavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry Gemini quota HTTP 429 before fallback', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), {
      status: 429, headers: { 'retry-after': '60' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const gemini = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', undefined, 5000, 3, 0);
    const next = {
      configured: true,
      name: 'groq',
      model: 'fallback-model',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'fallback response' } })),
    };
    const result = await new FallbackLlmProvider([gemini, next]).complete([], []);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(next.complete).toHaveBeenCalledOnce();
    expect(result.provider).toBe('groq');
  });

  it('does not probe a daily-quota model again on the next request', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'free-models-per-day quota exhausted' },
    }), { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const unavailable = new OpenRouterProvider('openrouter-test-key', 'free-model', 'https://openrouter.ai/api/v1', 5000, 0, 0);
    const next = {
      configured: true,
      name: 'groq',
      model: 'next-model',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'fallback response' } })),
    };
    const chain = new FallbackLlmProvider([unavailable, next]);
    await chain.complete([{ role: 'user', content: 'Find food' }], []);
    await chain.complete([{ role: 'user', content: 'Find more food' }], []);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(next.complete).toHaveBeenCalledTimes(2);
  });

  it('aborts a Gemini request at the configured total timeout', async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiProvider('secret-test-key', 'gemini-3.8-flash', undefined, 5, 0, 0);
    await expect(provider.complete([{ role: 'user', content: 'Hello' }], [])).rejects.toMatchObject({
      code: 'AgentUnavailable', message: expect.stringContaining('timed out'),
    });
    expect(signal?.aborted).toBe(true);
  });

  it('uses Groq with the same OpenAI-compatible tool-call translation', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'groq-call', type: 'function', function: { name: 'search_restaurants', arguments: '{"max_price":300}' } }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GroqProvider('groq-test-key', 'openai/gpt-oss-20b', 'https://api.groq.com/openai/v1', 5000, 0, 0);
    const result = await provider.complete([{ role: 'user', content: 'Find spicy food under 300' }], tools);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer groq-test-key');
    expect(JSON.parse(String(init?.body)).max_tokens).toBeGreaterThan(0);
    expect(result.provider).toBe('groq');
    expect(result.message.tool_calls?.[0].function.name).toBe('search_restaurants');
  });

  it('strips Gemini-only thought signatures when falling back to Groq', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Recovered on Groq.' } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GroqProvider('groq-test-key', 'openai/gpt-oss-20b', 'https://api.groq.com/openai/v1', 5000, 0, 0);
    await provider.complete([
      { role: 'user', content: 'Continue' },
      {
        role: 'assistant', content: null, tool_calls: [{
          id: 'gemini-call', type: 'function',
          function: { name: 'search_restaurants', arguments: '{"city":"Mumbai"}', thoughtSignature: 'gemini-only', thought_signature: 'gemini-only' },
        }],
      },
    ], tools);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.messages[1].tool_calls[0].function).toEqual({ name: 'search_restaurants', arguments: '{"city":"Mumbai"}' });
  });

  it('does not retry a Groq model after HTTP 429 and advances to the next model', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'rate limited' },
    }), { status: 429, headers: { 'retry-after': '60' } }));
    vi.stubGlobal('fetch', fetchMock);
    const rateLimited = new GroqProvider('groq-test-key', 'configured-model-a', 'https://api.groq.com/openai/v1', 5000, 3, 0);
    const next = {
      configured: true,
      name: 'groq',
      model: 'configured-model-b',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'fallback succeeded' } })),
    };
    const chain = new FallbackLlmProvider([rateLimited, next], undefined, 60_000);
    const result = await chain.complete([{ role: 'user', content: 'Find food' }], tools);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(next.complete).toHaveBeenCalledOnce();
    expect(result.message.content).toBe('fallback succeeded');
  });

  it('uses OpenRouter from its own environment configuration and preserves tool calls', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'openrouter-call', type: 'function', function: { name: 'search_restaurants', arguments: '{"city":"Mumbai"}' },
      }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenRouterProvider('openrouter-test-key', 'configured-openrouter-model', 'https://openrouter.ai/api/v1', 5000, 0, 0);
    const result = await provider.complete([{ role: 'user', content: 'Find food' }], tools);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer openrouter-test-key');
    expect(result.provider).toBe('openrouter');
    expect(result.message.tool_calls?.[0].function.name).toBe('search_restaurants');
  });

  it('returns OpenRouter final text for the same agent response path used by Gemini and Groq', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'I found three vegetarian restaurants under ₹300.' } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenRouterProvider('openrouter-test-key', 'configured-openrouter-model', 'https://openrouter.ai/api/v1', 5000, 0, 0);
    const result = await provider.complete([{ role: 'user', content: 'Find vegetarian food under ₹300' }], tools);
    expect(result.provider).toBe('openrouter');
    expect(result.message.content).toBe('I found three vegetarian restaurants under ₹300.');
    expect(result.message.tool_calls).toBeUndefined();
  });

  it.each([
    [404, 'model not found'],
    [402, 'quota exceeded'],
  ])('falls through OpenRouter HTTP %s without retrying the unavailable model', async (status, detail) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: { message: detail } }), { status }));
    vi.stubGlobal('fetch', fetchMock);
    const unavailable = new OpenRouterProvider('openrouter-test-key', 'unavailable-model', 'https://openrouter.ai/api/v1', 5000, 3, 0);
    const next = {
      configured: true,
      name: 'groq',
      model: 'next-model',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'next model response' } })),
    };
    const result = await new FallbackLlmProvider([unavailable, next]).complete([], []);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(next.complete).toHaveBeenCalledOnce();
    expect(result.message.content).toBe('next model response');
  });

  it('returns ordinary conversational Groq responses without requiring tools', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Hello! How can I help with dinner today?' } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GroqProvider('groq-test-key', 'openai/gpt-oss-20b', 'https://api.groq.com/openai/v1', 5000, 0, 0);
    const result = await provider.complete([{ role: 'user', content: 'Hello Twiggy' }], []);
    expect(result.message.content).toContain('How can I help');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('normalizes only a registered Groq tool name with an internal channel suffix', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'groq-call', type: 'function', function: { name: 'get_menu<|channel|>commentary', arguments: '{"restaurant_id":"R001","max_price":300}' } }] } }],
    }), { status: 200 })));
    const provider = new GroqProvider('groq-test-key', 'openai/gpt-oss-20b', undefined, 5000, 0, 0);
    const result = await provider.complete([{ role: 'user', content: 'Find food' }], [{
      type: 'function', function: { name: 'get_menu', parameters: {} },
    }]);
    expect(result.message.tool_calls?.[0].function.name).toBe('get_menu');
    expect(result.message.tool_calls?.[0].function.arguments).toBe('{"restaurant_id":"R001","max_price":300}');
  });

  it('falls back to Groq only after the configured Gemini provider is unavailable', async () => {
    const primary = {
      configured: true,
      name: 'gemini',
      complete: vi.fn(async () => { throw new AppError(503, 'AgentUnavailable', 'temporary upstream failure'); }),
    };
    const fallback = {
      configured: true,
      name: 'groq',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'Found verified restaurants.' } })),
    };
    const provider = new FallbackLlmProvider(primary, fallback);
    const result = await provider.complete([{ role: 'user', content: 'Find something spicy' }], tools);
    expect(primary.complete).toHaveBeenCalledOnce();
    expect(fallback.complete).toHaveBeenCalledOnce();
    expect(result.provider).toBe('groq');
    expect(result.message.content).toContain('verified');
  });

  it('falls back after a Gemini AbortController timeout', async () => {
    const primary = {
      configured: true,
      name: 'gemini',
      complete: vi.fn(async () => { throw new AppError(503, 'AgentUnavailable', 'request timed out'); }),
    };
    const fallback = {
      configured: true,
      name: 'groq',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'fallback response' } })),
    };
    const result = await new FallbackLlmProvider(primary, fallback).complete([], []);
    expect(fallback.complete).toHaveBeenCalledOnce();
    expect(result.provider).toBe('groq');
  });

  it('does not retry the unavailable primary on every later agent turn', async () => {
    const primary = {
      configured: true,
      name: 'gemini',
      complete: vi.fn(async () => { throw new AppError(503, 'AgentUnavailable', 'request timed out'); }),
    };
    const fallback = {
      configured: true,
      name: 'groq',
      complete: vi.fn(async () => ({ provider: 'groq', message: { role: 'assistant' as const, content: 'ok' } })),
    };
    const provider = new FallbackLlmProvider(primary, fallback, 60_000);
    await provider.complete([], []);
    await provider.complete([], []);
    expect(primary.complete).toHaveBeenCalledOnce();
    expect(fallback.complete).toHaveBeenCalledTimes(2);
  });

  it('does not fall back for a provider error outside the unavailable contract', async () => {
    const primary = {
      configured: true,
      complete: vi.fn(async () => { throw new AppError(400, 'InvalidProviderRequest', 'bad request'); }),
    };
    const fallback = { configured: true, complete: vi.fn(async () => ({ message: { role: 'assistant' as const, content: 'fallback' } })) };
    await expect(new FallbackLlmProvider(primary, fallback).complete([], [])).rejects.toMatchObject({ code: 'InvalidProviderRequest' });
    expect(fallback.complete).not.toHaveBeenCalled();
  });

  it('walks an ordered multi-model chain and preserves the same tool-call request', async () => {
    const calls: string[] = [];
    const providers = ['gemini', 'groq/model-a', 'groq/model-b', 'groq/model-c'].map((name, index) => ({
      configured: true,
      name,
      complete: vi.fn(async (messages: AgentMessage[], receivedTools: AgentTool[]) => {
        calls.push(`${name}:${messages[0]?.content}:${receivedTools[0]?.function.name}`);
        if (index < 3) throw new AppError(503, 'AgentUnavailable', `${name} unavailable`);
        return { provider: name, message: { role: 'assistant' as const, content: 'ready' } };
      }),
    }));
    const chain = new FallbackLlmProvider(providers, undefined, 60_000);
    const result = await chain.complete([{ role: 'system', content: 'system' }], tools);
    expect(result.provider).toBe('groq/model-c');
    expect(calls).toEqual([
      'gemini:system:search_restaurants',
      'groq/model-a:system:search_restaurants',
      'groq/model-b:system:search_restaurants',
      'groq/model-c:system:search_restaurants',
    ]);
  });

  it('does not call a model again while its fallback cooldown is active', async () => {
    const primary = {
      configured: true,
      name: 'gemini',
      complete: vi.fn(async () => { throw new AppError(503, 'AgentUnavailable', 'quota exhausted'); }),
    };
    const fallback = {
      configured: true,
      name: 'groq/openai/gpt-oss-20b',
      complete: vi.fn(async () => ({ provider: 'groq/openai/gpt-oss-20b', message: { role: 'assistant' as const, content: 'ok' } })),
    };
    const chain = new FallbackLlmProvider([primary, fallback], undefined, 60_000);
    await chain.complete([], []);
    await chain.complete([], []);
    expect(primary.complete).toHaveBeenCalledOnce();
    expect(fallback.complete).toHaveBeenCalledTimes(2);
  });

  it('retries the chain after all model cooldowns expire', async () => {
    vi.useFakeTimers();
    try {
      const primary = {
        configured: true,
        name: 'gemini',
        complete: vi.fn()
          .mockRejectedValueOnce(new AppError(503, 'AgentUnavailable', 'temporary failure'))
          .mockResolvedValue({ provider: 'gemini', message: { role: 'assistant' as const, content: 'recovered' } }),
      };
      const fallback = {
        configured: true,
        name: 'groq/openai/gpt-oss-20b',
        complete: vi.fn(async () => { throw new AppError(503, 'AgentUnavailable', 'temporary failure'); }),
      };
      const chain = new FallbackLlmProvider([primary, fallback], undefined, 1_000);
      await expect(chain.complete([], [])).rejects.toMatchObject({ code: 'AgentUnavailable' });
      await expect(chain.complete([], [])).rejects.toMatchObject({ code: 'AgentUnavailable' });
      expect(primary.complete).toHaveBeenCalledOnce();
      expect(fallback.complete).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1_001);
      const result = await chain.complete([], []);
      expect(result.message.content).toBe('recovered');
      expect(primary.complete).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
