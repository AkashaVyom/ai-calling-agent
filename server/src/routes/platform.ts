import { Router } from 'express';
import { z } from 'zod';
import { createTemporaryPassword, hashPassword } from '../auth.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import { AppError } from '../errors.js';
import type { Live } from '../live.js';
import { requireAuth, requirePlatform } from '../middleware.js';
import { parse } from '../validate.js';

const slug = z
  .string().trim().toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'The link name can use small letters, numbers and single dashes only.')
  .min(3, 'The link name needs at least 3 letters.').max(40);
const limit = z.coerce.number().int().min(1, 'The daily limit must be at least 1.').max(5000);
const adminFields = { adminName: z.string().trim().min(1, 'Please enter the admin name.').max(100), adminEmail: z.string().trim().toLowerCase().email('Please enter a valid email.') };

/**
 * For AkashaVyom Labs only: create shops, pause them, set limits.
 * It shows how many calls a shop had, never what customers said or their phone numbers.
 */
export function createPlatformRouter(live: Live): Router {
  const router = Router();
  router.use(requireAuth, requirePlatform);
  const taken = (err: unknown): never => {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    const onSlug = JSON.stringify((err as { meta?: unknown }).meta ?? '').includes('slug');
    throw new AppError(409, onSlug ? 'This link name is already used by another shop.' : 'This email is already used. Please use another one.');
  };

  router.get('/shops', async (_req, res) => {
    const since = new Date(Date.now() - 30 * 24 * 3_600_000);
    const [shops, recent] = await withDbRetry(() =>
      Promise.all([
        prisma.shop.findMany({
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, slug: true, name: true, status: true, maxDailyCalls: true, createdAt: true,
            _count: { select: { users: true, products: true, faqs: true } },
            users: { where: { role: 'ADMIN', isActive: true }, select: { name: true, email: true }, orderBy: { createdAt: 'asc' }, take: 1 },
          },
        }),
        prisma.call.groupBy({ by: ['shopId'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      ])
    );
    const calls = new Map(recent.map((r) => [r.shopId, r._count._all]));
    res.json({
      platformDailyLimit: config.MAX_DAILY_CALLS,
      shops: shops.map(({ users, _count, ...shop }) => ({
        ...shop, admin: users[0] ?? null, people: _count.users, products: _count.products, answers: _count.faqs, calls30Days: calls.get(shop.id) ?? 0,
      })),
    });
  });

  router.post('/shops', async (req, res) => {
    const body = parse(
      z.object({ name: z.string().trim().min(1, 'Please enter the shop name.').max(120), slug, phone: z.string().trim().min(1, 'Please enter the shop phone number.').max(40), maxDailyCalls: limit.default(50), ...adminFields }),
      req.body
    );
    const password = createTemporaryPassword();
    const passwordHash = await hashPassword(password);
    try {
      // The shop and its first admin are saved together, or not at all.
      await prisma.shop.create({
        data: {
          name: body.name, slug: body.slug, phone: body.phone, maxDailyCalls: body.maxDailyCalls, openingHours: 'Opening hours are not set yet',
          users: { create: { name: body.adminName, email: body.adminEmail, role: 'ADMIN', passwordHash, mustChangePassword: true } },
        },
      });
    } catch (err) {
      taken(err);
    }
    res.status(201).json({ temporaryPassword: password, email: body.adminEmail, slug: body.slug });
  });

  router.patch('/shops/:id', async (req, res) => {
    const data = parse(z.object({ status: z.enum(['ACTIVE', 'PAUSED']).optional(), maxDailyCalls: limit.optional() }), req.body);
    const updated = await prisma.shop.updateMany({ where: { id: req.params.id }, data });
    if (updated.count === 0) throw new AppError(404, 'We could not find this shop.');
    res.json({ ok: true });
  });

  /** For a shop whose only admin is locked out. */
  router.post('/shops/:id/reset-admin', async (req, res) => {
    const admin = await prisma.user.findFirst({ where: { shopId: req.params.id, role: 'ADMIN', isActive: true }, orderBy: { createdAt: 'asc' } });
    if (!admin) throw new AppError(404, 'This shop has no active admin.');
    const password = createTemporaryPassword();
    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(password), mustChangePassword: true, isOnline: false, sessionVersion: { increment: 1 } },
    });
    live.disconnectUser(admin.id);
    res.json({ temporaryPassword: password, email: admin.email });
  });

  return router;
}
