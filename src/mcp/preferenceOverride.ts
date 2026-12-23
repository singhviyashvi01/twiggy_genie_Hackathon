import crypto from 'node:crypto';
import { env } from '../config/env';
import type { Diet } from '../types/domain';
import { normalizeAllergens } from '../services/policyService';

export interface PreferenceOverride {
  diet?: Diet;
  removeAllergens?: string[];
  budget?: number;
}

interface SignedOverride extends PreferenceOverride {
  scope: 'agent-preference-override';
  userId: string;
  expiresAt: number;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');
}

export function createPreferenceOverrideToken(userId: string, override: PreferenceOverride): string {
  const payload: SignedOverride = {
    ...override,
    ...(override.removeAllergens ? { removeAllergens: normalizeAllergens(override.removeAllergens) } : {}),
    scope: 'agent-preference-override',
    userId,
    expiresAt: Date.now() + 120_000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

export function verifyPreferenceOverrideToken(token: string | undefined, userId: string): PreferenceOverride | null {
  if (!token) return null;
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;
  const expected = sign(encoded);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedOverride;
    if (payload.scope !== 'agent-preference-override' || payload.userId !== userId || payload.expiresAt <= Date.now()) return null;
    return {
      ...(payload.diet ? { diet: payload.diet } : {}),
      ...(payload.removeAllergens ? { removeAllergens: normalizeAllergens(payload.removeAllergens) } : {}),
      ...(typeof payload.budget === 'number' ? { budget: payload.budget } : {}),
    };
  } catch {
    return null;
  }
}
