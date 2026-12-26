import express, { Router } from 'express';
import { z } from 'zod';
import { createTemporaryPassword, hashPassword } from '../auth.js';
import { prisma, withDbRetry } from '../db.js';
import type { CallEngine } from '../engine.js';
import { AppError } from '../errors.js';
import { describeHours, startOfDay, weeklyHoursSchema } from '../hours.js';
import { normalise } from '../knowledge.js';
import type { Live } from '../live.js';
import { requireAuth, requireShopAdmin, requireShopUser, type AuthedRequest } from '../middleware.js';
import { saveOrder, showOrderToCustomer } from '../orders.js';
import { audioType, MAX_TUNE_BYTES, MAX_TUNES, requireTune } from '../tunes.js';
import { parse } from '../validate.js';
import { phoneField } from './calls.js';

const text = (max: number, message?: string) => z.string().trim().min(1, message).max(max);
const productSchema = z.object({
  name: text(150, 'Please enter the product name.'),
  aliases: z.string().trim().max(500).default(''),
  category: text(80, 'Please enter a category.'),
  priceInr: z.coerce.number().int('Use a full rupee amount.').min(0, 'Please enter a price.').max(100_000_000),
  description: z.string().trim().max(1000).default(''),
  isActive: z.boolean().default(true),
  inStock: z.boolean().default(true),
});
const answerSchema = z.object({
  question: text(300, 'Please enter the question.'),
  aliases: z.string().trim().max(500).default(''),
  answer: text(1500, 'Please enter the answer.'),
  isActive: z.boolean().default(true),
});
const email = z.string().trim().toLowerCase().email('Please enter a valid email.').max(200);
const role = z.enum(['ADMIN', 'STAFF']);

const withItems = { items: { orderBy: { position: 'asc' as const }, select: { id: true, name: true, quantity: true, priceInr: true } } };

const isUniqueError = (err: unknown) => (err as { code?: string }).code === 'P2002';

/**
 * Everything one shop can see and change.
 * The shop always comes from the logged-in person. It is never read from the address or the request,
 * and every query below includes it, so another shop's ID simply finds nothing.
 */
export function createShopRouter(engine: CallEngine, live: Live): Router {
  const router = Router();
  router.use(requireAuth, requireShopUser);
  const shopIdOf = (req: unknown) => (req as AuthedRequest).user.shopId!;
  const notFound = (count: number) => {
    if (count === 0) throw new AppError(404, 'We could not find this. It may have been removed.');
  };

  router.get('/dashboard', async (req, res) => {
    const shopId = shopIdOf(req);
    const shop = await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: shopId } }));
    const today = { shopId, createdAt: { gte: startOfDay(shop.timezone) } };
    const [total, byStaff, byAi, openRequests, products, answers, team, recent] = await Promise.all([
      prisma.call.count({ where: today }),
      prisma.call.count({ where: { ...today, answeredById: { not: null } } }),
      prisma.call.count({ where: { ...today, handledByAi: true } }),
      prisma.request.count({ where: { shopId, status: 'OPEN' } }),
      prisma.product.count({ where: { shopId, isActive: true } }),
      prisma.faq.count({ where: { shopId, isActive: true } }),
      prisma.user.findMany({ where: { shopId, isActive: true }, select: { id: true } }),
      prisma.request.findMany({ where: { shopId, status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 5, include: withItems }),
    ]);
    res.json({
      today: { total, byStaff, byAi, missed: total - byStaff - byAi, limit: shop.maxDailyCalls },
      openRequests,
      recentRequests: recent,
      setup: { products: products > 0, answers: answers > 0, hours: shop.weeklyHours !== null, team: team.length > 1 },
    });
  });

  // ---------- calls ----------

  const callSummary = {
    id: true, status: true, customerName: true, handledByAi: true, aiReason: true, endReason: true,
    createdAt: true, answeredAt: true, endedAt: true, answeredBy: { select: { name: true } },
    _count: { select: { requests: true } },
  } as const;

  router.get('/calls', async (req, res) => {
    const { show, before } = parse(
      z.object({ show: z.enum(['all', 'staff', 'ai', 'missed']).default('all'), before: z.string().max(60).optional() }),
      req.query
    );
    const filter = {
      all: {},
      staff: { answeredById: { not: null } },
      ai: { handledByAi: true },
      missed: { answeredById: null, handledByAi: false, status: { in: ['MISSED', 'DECLINED', 'FAILED'] as Array<'MISSED' | 'DECLINED' | 'FAILED'> } },
    }[show];
    const calls = await withDbRetry(() =>
      prisma.call.findMany({
        where: { shopId: shopIdOf(req), ...filter },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 31,
        ...(before ? { cursor: { id: before }, skip: 1 } : {}),
        select: callSummary,
      })
    );
    res.json({ calls: calls.slice(0, 30), hasMore: calls.length > 30 });
  });

  router.get('/calls/:id', async (req, res) => {
    const call = await withDbRetry(() =>
      prisma.call.findFirst({
        where: { id: req.params.id, shopId: shopIdOf(req) },
        select: {
          ...callSummary,
          transcript: { orderBy: [{ spokenAt: 'asc' }, { id: 'asc' }], select: { id: true, role: true, text: true, latencyMs: true, spokenAt: true } },
          recordings: { orderBy: { createdAt: 'asc' }, select: { id: true, createdAt: true } },
          answeredById: true,
          requests: { orderBy: { createdAt: 'asc' }, include: { ...withItems, handledBy: { select: { name: true } } } },
        },
      })
    );
    if (!call) throw new AppError(404, 'We could not find this call.');
    const me = (req as unknown as AuthedRequest).user;
    const { recordings, answeredById, ...rest } = call;
    const mayListen = me.role === 'ADMIN' || answeredById === me.id;
    res.json({ call: { ...rest, hasRecording: recordings.length > 0, recordings: mayListen ? recordings : [] } });
  });

  /** Voices are private: only the shop admin and the person who answered can listen. */
  router.get('/calls/:id/recordings/:recordingId', async (req, res) => {
    const me = (req as unknown as AuthedRequest).user;
    const recording = await withDbRetry(() =>
      prisma.recording.findFirst({
        where: { id: req.params.recordingId, callId: req.params.id, shopId: me.shopId!, ...(me.role === 'ADMIN' ? {} : { call: { answeredById: me.id } }) },
        include: { chunks: { orderBy: { seq: 'asc' } } },
      })
    );
    if (!recording) throw new AppError(404, 'We could not find this recording.');
    res.setHeader('Content-Type', recording.mime);
    res.send(Buffer.concat(recording.chunks.map((c) => Buffer.from(c.data))));
  });

  /** A staff member writes the order of one call. It is the same order that the AI would make, with the same number. */
  router.put('/calls/:id/order', async (req, res) => {
    const me = (req as unknown as AuthedRequest).user;
    const body = parse(
      z.object({
        name: text(100, 'Please enter the customer name.'),
        phone: phoneField,
        confirmed: z.boolean(),
        items: z
          .array(
            z.object({
              name: text(200, 'Please enter the product name.'),
              quantity: z.coerce.number().int().min(1, 'The quantity must be at least 1.').max(10_000),
              priceInr: z.coerce.number().int('Use a full rupee amount.').min(0, 'Please enter a price.').max(100_000_000),
            })
          )
          .min(1, 'Please add at least one product.')
          .max(30, 'One order can have up to 30 products.'),
      }),
      req.body
    );
    const call = await withDbRetry(() => prisma.call.findFirst({ where: { id: req.params.id, shopId: me.shopId! } }));
    if (!call) throw new AppError(404, 'We could not find this call.');
    if (call.status === 'AI_ACTIVE' || call.status === 'RINGING') throw new AppError(409, 'Please wait until this call is finished.');
    const totalInr = body.items.reduce((sum, i) => sum + i.quantity * i.priceInr, 0);
    if (totalInr > 2_000_000_000) throw new AppError(400, 'This total is too large. Please check the quantities.');
    const { orderNo } = await saveOrder(call, { name: body.name, phone: body.phone }, { items: body.items, totalInr }, { id: me.id, confirmed: body.confirmed });
    live.shopChanged(me.shopId!, 'requests');
    await showOrderToCustomer(live, call.id);
    res.json({ ok: true, orderNo });
  });

  router.delete('/calls/:id', requireShopAdmin, async (req, res) => {
    const removed = await prisma.call.deleteMany({
      where: { id: req.params.id as string, shopId: shopIdOf(req), status: { in: ['ENDED', 'MISSED', 'DECLINED', 'FAILED'] } },
    });
    notFound(removed.count);
    live.shopChanged(shopIdOf(req), 'calls');
    res.json({ ok: true });
  });

  // ---------- requests ----------

  router.get('/requests', async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(['OPEN', 'DONE']).default('OPEN') }), req.query);
    const requests = await withDbRetry(() =>
      prisma.request.findMany({
        where: { shopId: shopIdOf(req), status },
        orderBy: status === 'OPEN' ? { createdAt: 'desc' } : { handledAt: 'desc' },
        take: 200,
        include: { ...withItems, handledBy: { select: { name: true } } },
      })
    );
    res.json({ requests });
  });

  router.patch('/requests/:id', async (req, res) => {
    const change = parse(
      z.union([
        z.object({ stage: z.enum(['NEW', 'CALLED', 'CONFIRMED', 'DELIVERED', 'CANCELLED']) }),
        z.object({ status: z.enum(['OPEN', 'DONE']) }),
      ]),
      req.body
    );
    const me = (req as unknown as AuthedRequest).user;
    // Orders move by step. Messages are only open or done.
    const stage = 'stage' in change ? change.stage : undefined;
    const status = 'stage' in change ? (stage === 'DELIVERED' || stage === 'CANCELLED' ? 'DONE' : 'OPEN') : change.status;
    const updated = await prisma.request.updateMany({
      where: { id: req.params.id, shopId: me.shopId!, ...(stage ? { type: 'ORDER' } : { type: { not: 'ORDER' } }) },
      data: status === 'DONE' ? { status, stage, handledById: me.id, handledAt: new Date() } : { status, stage, handledById: stage && stage !== 'NEW' ? me.id : null, handledAt: null },
    });
    notFound(updated.count);
    live.shopChanged(me.shopId!, 'requests');
    if (stage) {
      const order = await prisma.request.findUnique({ where: { id: req.params.id }, select: { callId: true } });
      if (order) await showOrderToCustomer(live, order.callId);
    }
    res.json({ ok: true });
  });

  // ---------- products and answers (everyone reads, admin changes) ----------

  router.get('/products', async (req, res) => {
    res.json({ products: await withDbRetry(() => prisma.product.findMany({ where: { shopId: shopIdOf(req) }, orderBy: [{ category: 'asc' }, { name: 'asc' }] })) });
  });
  router.post('/products', requireShopAdmin, async (req, res) => {
    const data = parse(productSchema, req.body);
    res.status(201).json({ product: await prisma.product.create({ data: { ...data, shopId: shopIdOf(req) } }) });
  });
  /** Adds many products at once. A product with the same name is updated, so the same file can be used again. */
  router.post('/products/import', requireShopAdmin, async (req, res) => {
    const shopId = shopIdOf(req);
    const { rows } = parse(z.object({ rows: z.array(productSchema).min(1, 'The file has no products.').max(1000, 'Please add up to 1,000 products at a time.') }), req.body);
    const byName = new Map(rows.map((row) => [normalise(row.name), row])); // The last row wins when a name is repeated.
    const existing = new Map((await prisma.product.findMany({ where: { shopId }, select: { id: true, name: true } })).map((p) => [normalise(p.name), p.id]));
    const added = [...byName].filter(([key]) => !existing.has(key)).map(([, row]) => ({ ...row, shopId }));
    const changed = [...byName].filter(([key]) => existing.has(key));
    await prisma.$transaction(
      async (tx) => {
        if (added.length > 0) await tx.product.createMany({ data: added });
        for (const [key, row] of changed) await tx.product.updateMany({ where: { id: existing.get(key)!, shopId }, data: row });
      },
      { timeout: 60_000 }
    );
    res.json({ added: added.length, updated: changed.length });
  });
  /** Staff can change stock too, because they are the ones in the shop. */
  router.patch('/products/:id/stock', async (req, res) => {
    const { inStock } = parse(z.object({ inStock: z.boolean() }), req.body);
    notFound((await prisma.product.updateMany({ where: { id: req.params.id, shopId: shopIdOf(req) }, data: { inStock } })).count);
    res.json({ ok: true });
  });
  router.put('/products/:id', requireShopAdmin, async (req, res) => {
    const data = parse(productSchema, req.body);
    notFound((await prisma.product.updateMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) }, data })).count);
    res.json({ ok: true });
  });
  router.delete('/products/:id', requireShopAdmin, async (req, res) => {
    notFound((await prisma.product.deleteMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) } })).count);
    res.json({ ok: true });
  });

  router.get('/answers', async (req, res) => {
    res.json({ answers: await withDbRetry(() => prisma.faq.findMany({ where: { shopId: shopIdOf(req) }, orderBy: { createdAt: 'asc' } })) });
  });
  router.post('/answers', requireShopAdmin, async (req, res) => {
    const data = parse(answerSchema, req.body);
    res.status(201).json({ answer: await prisma.faq.create({ data: { ...data, shopId: shopIdOf(req) } }) });
  });
  router.put('/answers/:id', requireShopAdmin, async (req, res) => {
    const data = parse(answerSchema, req.body);
    notFound((await prisma.faq.updateMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) }, data })).count);
    res.json({ ok: true });
  });
  router.delete('/answers/:id', requireShopAdmin, async (req, res) => {
    notFound((await prisma.faq.deleteMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) } })).count);
    res.json({ ok: true });
  });

  // ---------- team ----------

  router.get('/team', async (req, res) => {
    const people = await withDbRetry(() =>
      prisma.user.findMany({
        where: { shopId: shopIdOf(req) },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        select: {
          id: true, name: true, email: true, role: true, isOnline: true, isActive: true, mustChangePassword: true,
          answeredCalls: { where: { status: 'ANSWERED' }, select: { id: true }, take: 1 },
        },
      })
    );
    res.json({
      people: people.map(({ answeredCalls, isOnline, ...p }) => ({
        ...p,
        presence: answeredCalls.length > 0 ? 'on-call' : isOnline && live.isStaffConnected(p.id) ? 'online' : 'offline',
      })),
    });
  });

  router.post('/team', requireShopAdmin, async (req, res) => {
    const data = parse(z.object({ name: text(100, 'Please enter a name.'), email, role }), req.body);
    const password = createTemporaryPassword();
    try {
      await prisma.user.create({
        data: { ...data, shopId: shopIdOf(req), passwordHash: await hashPassword(password), mustChangePassword: true },
      });
    } catch (err) {
      if (isUniqueError(err)) throw new AppError(409, 'This email is already used. Please use another one.');
      throw err;
    }
    live.shopChanged(shopIdOf(req), 'team');
    res.status(201).json({ temporaryPassword: password });
  });

  router.patch('/team/:id', requireShopAdmin, async (req, res) => {
    const me = (req as unknown as AuthedRequest).user;
    const id = req.params.id as string;
    if (id === me.id) throw new AppError(400, 'You cannot change your own access. Ask another admin.');
    const { resetPassword, ...change } = parse(
      z.object({ role: role.optional(), isActive: z.boolean().optional(), resetPassword: z.boolean().optional() }),
      req.body
    );
    const password = resetPassword ? createTemporaryPassword() : null;
    const updated = await prisma.user.updateMany({
      where: { id, shopId: me.shopId! },
      data: {
        ...change,
        ...(password ? { passwordHash: await hashPassword(password), mustChangePassword: true } : {}),
        // Blocking or a new password signs the person out everywhere at once.
        ...(password || change.isActive === false ? { sessionVersion: { increment: 1 }, isOnline: false } : {}),
      },
    });
    notFound(updated.count);
    if (password || change.isActive === false) {
      const talking = await prisma.call.findFirst({ where: { answeredById: id, status: 'ANSWERED' }, select: { id: true } });
      if (talking) await engine.finish(talking.id, 'staff_left');
      live.disconnectUser(id);
      await engine.reviewRinging(me.shopId!);
    }
    live.shopChanged(me.shopId!, 'team');
    res.json({ ok: true, temporaryPassword: password });
  });

  // ---------- settings ----------

  const settingsFields = {
    slug: true, name: true, phone: true, description: true, openingHours: true, weeklyHours: true, timezone: true,
    aiEnabled: true, ringSeconds: true, maxDailyCalls: true, status: true, keepDays: true, ringTune: true, callerTune: true, recordCalls: true,
  } as const;

  router.get('/settings', async (req, res) => {
    res.json({ shop: await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: shopIdOf(req) }, select: settingsFields })) });
  });

  router.put('/settings', requireShopAdmin, async (req, res) => {
    const data = parse(
      z.object({
        name: text(120, 'Please enter the shop name.'),
        phone: text(40, 'Please enter a phone number.'),
        description: z.string().trim().max(500).default(''),
        weeklyHours: weeklyHoursSchema,
        aiEnabled: z.boolean(),
        ringSeconds: z.number().int().min(10).max(45),
        keepDays: z.number().int().refine((n) => n === 0 || (n >= 7 && n <= 730), 'Please choose how long to keep calls.'),
        recordCalls: z.boolean(),
        ringTune: z.string().max(60),
        callerTune: z.string().max(60),
      }),
      req.body
    );
    await requireTune(shopIdOf(req), data.ringTune, false);
    await requireTune(shopIdOf(req), data.callerTune, true);
    const shop = await prisma.shop.update({
      where: { id: shopIdOf(req) },
      data: { ...data, openingHours: describeHours(data.weeklyHours) },
      select: settingsFields,
    });
    res.json({ shop });
  });

  // ---------- tunes ----------

  const tuneFields = { id: true, name: true } as const;
  router.get('/tunes', async (req, res) => {
    res.json({ tunes: await withDbRetry(() => prisma.shopTune.findMany({ where: { shopId: shopIdOf(req) }, select: tuneFields, orderBy: { createdAt: 'asc' } })) });
  });

  router.post('/tunes', requireShopAdmin, express.raw({ type: 'application/octet-stream', limit: MAX_TUNE_BYTES }), async (req, res) => {
    const shopId = shopIdOf(req);
    const { name } = parse(z.object({ name: text(80, 'Please give the tune a name.') }), req.query);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mime = audioType(data);
    if (!mime) throw new AppError(400, 'Please choose a music file: MP3, M4A, OGG or WAV.');
    if ((await prisma.shopTune.count({ where: { shopId } })) >= MAX_TUNES) throw new AppError(400, `You can keep up to ${MAX_TUNES} tunes. Delete one first.`);
    res.status(201).json({ tune: await prisma.shopTune.create({ data: { shopId, name, mime, data: new Uint8Array(data) }, select: tuneFields }) });
  });

  router.delete('/tunes/:id', requireShopAdmin, async (req, res) => {
    const shopId = shopIdOf(req);
    const value = `custom:${req.params.id as string}`;
    notFound((await prisma.shopTune.deleteMany({ where: { id: req.params.id as string, shopId } })).count);
    // Never leave a shop without a ring.
    await prisma.shop.updateMany({ where: { id: shopId, ringTune: value }, data: { ringTune: 'veena' } });
    await prisma.shop.updateMany({ where: { id: shopId, callerTune: value }, data: { callerTune: 'flute' } });
    res.json({ ok: true });
  });

  return router;
}
