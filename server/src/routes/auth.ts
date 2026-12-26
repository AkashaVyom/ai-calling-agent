import { Router } from 'express';
import { z } from 'zod';
import { createSessionToken, hashPassword, verifyPassword } from '../auth.js';
import { prisma, withDbRetry } from '../db.js';
import type { CallEngine } from '../engine.js';
import { AppError } from '../errors.js';
import type { Live } from '../live.js';
import { requireAuth, type AuthedRequest } from '../middleware.js';
import { createRateLimiter } from '../rateLimit.js';
import { parse } from '../validate.js';

export const newPassword = z.string().min(10, 'Use at least 10 characters for the password.').max(200);
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email('Please enter a valid email.'), password: z.string().min(1).max(200) });

// Checked when the email is unknown, so the answer takes the same time either way.
const decoyHash = hashPassword('not-a-real-account');

export function createAuthRouter(engine: CallEngine, live: Live): Router {
  const router = Router();
  const perAddress = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 30, what: 'login tries' });
  const perEmail = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 8, what: 'login tries for this email' });

  router.post(
    '/login',
    perAddress.middleware(),
    perEmail.middleware((req) => String((req.body as { email?: unknown })?.email ?? '').trim().toLowerCase().slice(0, 200)),
    async (req, res) => {
      const { email, password } = parse(loginSchema, req.body);
      const user = await withDbRetry(() =>
        prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true, isActive: true, sessionVersion: true } })
      );
      const correct = await verifyPassword(user?.passwordHash ?? (await decoyHash), password);
      if (!user || !correct) throw new AppError(401, 'The email or password is not correct.');
      if (!user.isActive) throw new AppError(403, 'This account is blocked. Please ask your shop admin.');
      res.json({ token: createSessionToken({ sub: user.id, ver: user.sessionVersion }) });
    }
  );

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: (req as AuthedRequest).user });
  });

  router.post('/password', requireAuth, async (req, res) => {
    const me = (req as AuthedRequest).user;
    const body = parse(z.object({ current: z.string().min(1).max(200), next: newPassword }), req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    if (!(await verifyPassword(user.passwordHash, body.current))) throw new AppError(400, 'Your current password is not correct.');
    if (body.current === body.next) throw new AppError(400, 'Please choose a different password.');
    const updated = await prisma.user.update({
      where: { id: me.id },
      data: { passwordHash: await hashPassword(body.next), mustChangePassword: false, sessionVersion: { increment: 1 } },
    });
    live.disconnectUser(me.id); // Signs out this person's other devices.
    res.json({ token: createSessionToken({ sub: updated.id, ver: updated.sessionVersion }) });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    const me = (req as AuthedRequest).user;
    if (me.shopId) await engine.setOnline(me.id, me.shopId, false);
    res.json({ ok: true });
  });

  return router;
}
