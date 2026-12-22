import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { env } from '../config/env';
import type { AuthenticatedUser, Address, Diet } from '../types/domain';

const PASSWORD_ROUNDS = 12;

function hashToken(token: string): string {
  return crypto.createHmac('sha256', env.SESSION_SECRET).update(token).digest('hex');
}

function generateToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function toAuthenticatedUser(user: {
  _id: { toString(): string };
  email: string;
  name?: string | null;
  city: string;
  diet: Diet;
  allergens: string[];
  foodPreferences: AuthenticatedUser['foodPreferences'];
  defaultBudget: number;
  address?: Address | null;
}): AuthenticatedUser {
  const address = user.address;
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name ?? undefined,
    city: user.city,
    diet: user.diet,
    allergens: user.allergens,
    foodPreferences: user.foodPreferences ?? [],
    defaultBudget: user.defaultBudget,
    address: address ? {
      ...(address.label !== undefined ? { label: address.label } : {}),
      ...(address.line1 !== undefined ? { line1: address.line1 } : {}),
      city: address.city,
      ...(address.lat !== undefined ? { lat: address.lat } : {}),
      ...(address.lng !== undefined ? { lng: address.lng } : {}),
    } : undefined,
  };
}

export async function createSession(userId: string): Promise<string> {
  const token = generateToken();
  await Session.create({
    tokenHash: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + env.SESSION_TTL_SECONDS * 1000),
  });
  return token;
}

export async function authenticateToken(token: string): Promise<AuthenticatedUser | null> {
  if (!token || token.length > 512) return null;
  const session = await Session.findOne({ tokenHash: hashToken(token) }).select('+tokenHash');
  if (!session || session.expiresAt.getTime() <= Date.now()) return null;
  const user = await User.findById(session.userId);
  return user ? toAuthenticatedUser(user) : null;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, PASSWORD_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export { hashToken };
