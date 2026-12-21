import type { NextFunction, Request, Response } from 'express';
import { authenticateToken } from '../services/authService';
import type { AuthenticatedUser } from '../types/domain';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export async function authenticateBearerHeader(header: string | undefined): Promise<AuthenticatedUser | null> {
  const match = header?.match(/^Bearer\s+([^\s]+)$/i);
  return match ? authenticateToken(match[1]) : null;
}

export async function requireBearerAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await authenticateBearerHeader(req.header('authorization'));
    if (!user) {
      res.status(401).json({ error: 'Unauthorized', message: 'A bearer token is required' });
      return;
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}
