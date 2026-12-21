import { describe, expect, it, vi } from 'vitest';
import { chatErrorMessage, runChatRequest } from '../frontend/src/chatRequest';

function ui() {
  return { mounted: true, busy: [] as boolean[], errors: [] as string[] };
}

describe('frontend chat request lifecycle', () => {
  it('clears loading and reports timeout when the request never resolves', async () => {
    const state = ui();
    const result = await runChatRequest(signal => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')))), {
      isMounted: () => state.mounted,
      setBusy: value => state.busy.push(value),
      setError: value => state.errors.push(value),
    }, new AbortController(), 5);
    expect(result).toBeUndefined();
    expect(state.busy).toEqual([true, false]);
    expect(state.errors[0]).toContain('timed out');
  });

  it('aborts on unmount without updating unmounted UI state', async () => {
    const state = ui();
    const controller = new AbortController();
    const resultPromise = runChatRequest(signal => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))), {
      isMounted: () => state.mounted,
      setBusy: value => state.busy.push(value),
      setError: value => state.errors.push(value),
    }, controller, 1000);
    state.mounted = false;
    controller.abort();
    expect(await resultPromise).toBeUndefined();
    expect(state.errors).toEqual([]);
    expect(state.busy).toEqual([true]);
  });

  it('maps provider and network errors to retryable user-facing messages', () => {
    expect(chatErrorMessage(new Error('The AI agent provider is unavailable (HTTP 503)'))).toContain('temporarily busy');
    expect(chatErrorMessage(new TypeError('Failed to fetch'))).toContain('could not reach');
  });
});
