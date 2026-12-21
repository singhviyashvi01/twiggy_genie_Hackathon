export const CHAT_TIMEOUT_MS = 45_000;

export interface ChatRequestUi {
  isMounted: () => boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
}

export function chatErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('timed out') || message.includes('AbortError')) return 'Twiggy timed out while waiting for an AI provider. Please try again.';
  if (message.includes('503') || message.includes('429') || message.includes('temporarily') || message.includes('unavailable')) {
    return 'Twiggy\'s AI providers are temporarily busy. Please try again in a moment.';
  }
  if (message.includes('Failed to fetch') || message.includes('NetworkError')) return 'Twiggy could not reach the backend. Check that it is running and try again.';
  return message || 'Twiggy could not complete that request. Please try again.';
}

export async function runChatRequest<T>(
  request: (signal: AbortSignal) => Promise<T>,
  ui: ChatRequestUi,
  controller: AbortController,
  timeoutMs = CHAT_TIMEOUT_MS,
): Promise<T | undefined> {
  if (!ui.isMounted()) return undefined;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  ui.setBusy(true);
  try {
    return await request(controller.signal);
  } catch (error) {
    if (ui.isMounted()) ui.setError(timedOut ? 'Twiggy timed out while waiting for an AI provider. Please try again.' : chatErrorMessage(error));
    return undefined;
  } finally {
    clearTimeout(timeout);
    if (ui.isMounted()) ui.setBusy(false);
  }
}
