import type { NextFunction, Request, Response } from 'express';
import { authenticateBearerToken, type AuthenticatedUser } from '../auth/service.js';
import { AppError } from '../errors.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      bearerToken?: string;
    }
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? null;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(
        'UNAUTHORIZED',
        'Missing Authorization: Bearer <token> header.',
        401,
      );
    }
    const user = await authenticateBearerToken(token);
    req.user = user;
    req.bearerToken = token;
    next();
  } catch (err) {
    next(err);
  }
}
