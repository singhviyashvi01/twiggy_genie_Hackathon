export const HIGH_VALUE_ORDER_THRESHOLD = 2_000;

export interface PendingConfirmation {
  confirmationId: string;
  total: number;
}

export function requiresFreshConfirmation(total: number): boolean {
  return total > HIGH_VALUE_ORDER_THRESHOLD;
}

export function confirmationMatches(
  pending: PendingConfirmation | null,
  confirmationId: unknown,
  explicitConfirmation: boolean,
): boolean {
  return Boolean(pending && explicitConfirmation && confirmationId === pending.confirmationId);
}
