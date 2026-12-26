import type { NextFunction, Request, Response } from 'express';
import { extractBearerToken, verifySessionToken } from './auth.js';
import { prisma, withDbRetry } from './db.js';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'STAFF' | 'PLATFORM';
  shopId: string | null;
  isOnline: boolean;
  mustChangePassword: boolean;
  shop: { id: string; slug: string; name: string; status: 'ACTIVE' | 'PAUSED'; ringTune: string; attendanceOn: boolean } | null;
}

export interface AuthedRequest extends Request {
  user: CurrentUser;
}

/** Reads the person fresh from the database each time, so blocking or role changes apply at once. */
export async function loadUserFromToken(token: string | null): Promise<CurrentUser | null> {
  const session = token ? verifySessionToken(token) : null;
  if (!session) return null;
  const user = await withDbRetry(() =>
    prisma.user.findUnique({
      where: { id: session.sub },
      include: { shop: { select: { id: true, slug: true, name: true, status: true, ringTune: true, attendanceOn: true } } },
    })
  );
  if (!user || !user.isActive || user.sessionVersion !== session.ver) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    shopId: user.shopId,
    isOnline: user.isOnline,
    mustChangePassword: user.mustChangePassword,
    shop: user.shop,
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = await loadUserFromToken(extractBearerToken(req.headers.authorization));
  if (!user) {
    res.status(401).json({ error: 'Please log in again.' });
    return;
  }
  (req as AuthedRequest).user = user;
  next();
}

function gate(allowed: (user: CurrentUser) => boolean, message: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as AuthedRequest).user;
    if (user.mustChangePassword) {
      res.status(403).json({ error: 'Please choose a new password first.' });
      return;
    }
    if (!allowed(user)) {
      res.status(403).json({ error: message });
      return;
    }
    next();
  };
}

export const requireShopUser = gate((user) => user.shopId !== null, 'This page is for shop staff.');
export const requireShopAdmin = gate(
  (user) => user.shopId !== null && user.role === 'ADMIN',
  'Only the shop admin can change this.'
);
export const requirePlatform = gate(
  (user) => user.role === 'PLATFORM' && user.shopId === null,
  'Only AkashaVyom Labs can open this page.'
);
