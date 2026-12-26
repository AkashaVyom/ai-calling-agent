import type { Parts } from '../app.js';
import express, { Router } from 'express';
import { z } from 'zod';
import { createTemporaryPassword, hashPassword } from '../auth.js';
import { prisma, withDbRetry } from '../db.js';
import { AppError } from '../errors.js';
import { describeHours, startOfDay, weeklyHoursSchema } from '../hours.js';
import { normalise } from '../knowledge.js';
import { CHECK_DAYS, quote } from '../offers.js';
import { requireAuth, requireShopAdmin, requireShopUser, type AuthedRequest } from '../middleware.js';
import { customerOrder, moveOrder, saveOrder, showOrderToCustomer, staffLines } from '../orders.js';
import { photoIds } from '../photos.js';
import { changeStock } from '../stock.js';
import { audioType, MAX_TUNE_BYTES, MAX_TUNES, requireTune } from '../tunes.js';
import { parse } from '../validate.js';
import { emailField, phoneField } from './calls.js';

const text = (max: number, message?: string) => z.string().trim().min(1, message).max(max);
const productSchema = z.object({
  name: text(150, 'Please enter the product name.'),
  aliases: z.string().trim().max(500).default(''),
  category: text(80, 'Please enter a category.'),
  priceInr: z.coerce.number().int('Use a full rupee amount.').min(0, 'Please enter a price.').max(100_000_000),
  description: z.string().trim().max(1000).default(''),
  isActive: z.boolean().default(true),
  inStock: z.boolean().default(true),
  featured: z.boolean().optional(),
  lowStockAt: z.coerce.number().int().min(0, 'Please enter 0 or more.').max(100_000).optional(),
});
/** A file may also bring the counted stock. */
const importSchema = productSchema.extend({ stock: z.number().int().min(0).max(10_000_000).optional() });
const answerSchema = z.object({
  question: text(300, 'Please enter the question.'),
  aliases: z.string().trim().max(500).default(''),
  answer: text(1500, 'Please enter the answer.'),
  isActive: z.boolean().default(true),
});
const email = z.string().trim().toLowerCase().email('Please enter a valid email.').max(200);
const role = z.enum(['ADMIN', 'STAFF']);

const withItems = { items: { orderBy: { position: 'asc' as const }, select: { id: true, name: true, quantity: true, priceInr: true, listPriceInr: true, offerText: true } } };

/** Adds what the shop should know about the customer's email. */
async function withEmail<T extends { id: string; callId: string; type: string }>(rows: T[]) {
  const orders = rows.filter((r) => r.type === 'ORDER');
  if (orders.length === 0) return rows.map((r) => ({ ...r, email: null }));
  const [checks, notices] = await Promise.all([
    prisma.emailCheck.findMany({ where: { callId: { in: orders.map((o) => o.callId) } }, select: { callId: true, email: true, verifiedAt: true } }),
    prisma.notice.findMany({ where: { orderId: { in: orders.map((o) => o.id) } }, orderBy: { createdAt: 'asc' }, select: { orderId: true, status: true, problem: true } }),
  ]);
  const byCall = new Map(checks.map((c) => [c.callId, c]));
  const last = new Map(notices.map((n) => [n.orderId, n]));
  return rows.map((r) => {
    const check = r.type === 'ORDER' ? byCall.get(r.callId) : undefined;
    const notice = last.get(r.id);
    return { ...r, email: check ? { address: check.email, verified: check.verifiedAt !== null, state: !notice ? 'none' : notice.status === 'SENT' ? 'sent' : notice.status === 'FAILED' ? 'failed' : 'waiting' } : null };
  });
}

const isUniqueError = (err: unknown) => (err as { code?: string }).code === 'P2002';

/**
 * Everything one shop can see and change.
 * The shop always comes from the logged-in person. It is never read from the address or the request,
 * and every query below includes it, so another shop's ID simply finds nothing.
 */
export function createShopRouter({ engine, live, alerts, emails, team: attendance }: Parts): Router {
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
    const [total, byStaff, byAi, openRequests, products, answers, team, recent, tickets, atWork, counted, unchecked] = await Promise.all([
      prisma.call.count({ where: today }),
      prisma.call.count({ where: { ...today, answeredById: { not: null } } }),
      prisma.call.count({ where: { ...today, handledByAi: true } }),
      prisma.request.count({ where: { shopId, status: 'OPEN' } }),
      prisma.product.count({ where: { shopId, isActive: true } }),
      prisma.faq.count({ where: { shopId, isActive: true } }),
      prisma.user.findMany({ where: { shopId, isActive: true }, select: { id: true } }),
      prisma.request.findMany({ where: { shopId, status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 5, include: withItems }),
      prisma.ticket.count({ where: { shopId, status: { not: 'SOLVED' } } }),
      prisma.user.findMany({
        where: { shopId, isActive: true, OR: shop.attendanceOn ? [{ attendance: { some: { state: { not: 'FINISHED' } } } }, { outsideOk: true, isOnline: true }] : [{ isOnline: true }] },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, isOnline: true, attendance: { where: { state: { not: 'FINISHED' } }, select: { state: true, punchInAt: true }, take: 1 }, devices: { select: { id: true }, take: 1 } },
      }),
      prisma.product.findMany({ where: { shopId, isActive: true, stock: { not: null } }, select: { id: true, name: true, stock: true, held: true, lowStockAt: true } }),
      prisma.product.count({ where: { shopId, isActive: true, stock: { not: null }, OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(Date.now() - CHECK_DAYS * 86_400_000) } }] } }),
    ]);
    const low = counted.filter((p) => p.stock! - p.held <= p.lowStockAt).sort((a, b) => a.stock! - a.held - (b.stock! - b.held));
    const waitingOrders = await prisma.request.count({ where: { shopId, status: 'OPEN', type: 'ORDER', stage: { in: ['NEW', 'CALLED'] } } });
    const callBacks = await prisma.request.count({ where: { shopId, status: 'OPEN', type: { not: 'ORDER' } } });
    res.json({
      today: { total, byStaff, byAi, missed: total - byStaff - byAi, limit: shop.maxDailyCalls },
      openRequests,
      waitingOrders, callBacks, openTickets: tickets,
      attendanceOn: shop.attendanceOn,
      atWork: atWork
        .filter((p) => shop.attendanceOn || live.isStaffConnected(p.id) || p.devices.length > 0)
        .map((p) => ({ id: p.id, name: p.name, state: p.attendance[0]?.state === 'BREAK' ? 'break' : p.isOnline ? 'online' : 'offline', since: p.attendance[0]?.punchInAt ?? null })),
      lowStock: low.slice(0, 8).map((p) => ({ id: p.id, name: p.name, free: p.stock! - p.held })), lowStockCount: low.length, uncheckedStock: unchecked,
      recentRequests: await withEmail(recent),
      setup: { products: products > 0, answers: answers > 0, hours: shop.weeklyHours !== null, team: team.length > 1 },
    });
  });

  // ---------- calls ----------

  const callSummary = {
    id: true, status: true, customerName: true, productName: true, takenOverAt: true, handledByAi: true, aiReason: true, endReason: true,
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
          recordings: { orderBy: { createdAt: 'asc' }, select: { id: true, createdAt: true, userId: true } },
          answeredById: true,
          tickets: { orderBy: { createdAt: 'asc' }, select: { id: true, number: true, problem: true, status: true } },
          requests: { orderBy: { createdAt: 'asc' }, include: { ...withItems, handledBy: { select: { name: true } } } },
        },
      })
    );
    if (!call) throw new AppError(404, 'We could not find this call.');
    const me = (req as unknown as AuthedRequest).user;
    const { recordings, answeredById: _, ...rest } = call;
    const mine = recordings.filter((r) => me.role === 'ADMIN' || r.userId === me.id).map(({ userId: __, ...r }) => r);
    res.json({ call: { ...rest, requests: await withEmail(rest.requests), hasRecording: recordings.length > 0, recordings: mine } });
  });

  /** Voices are private: only the shop admin and the person who answered can listen. */
  router.get('/calls/:id/recordings/:recordingId', async (req, res) => {
    const me = (req as unknown as AuthedRequest).user;
    const recording = await withDbRetry(() =>
      prisma.recording.findFirst({
        where: { id: req.params.recordingId, callId: req.params.id, shopId: me.shopId!, ...(me.role === 'ADMIN' ? {} : { userId: me.id }) },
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
        email: z.union([z.literal(''), emailField]).default(''),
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
    const { orderNo } = await saveOrder(call, { name: body.name, phone: body.phone }, await staffLines(me.shopId!, body.items), { id: me.id, name: me.name, confirmed: body.confirmed });
    live.shopChanged(me.shopId!, 'requests');
    live.shopChanged(me.shopId!, 'products');
    await showOrderToCustomer(live, call.id);
    // The order is safe now. A problem with the email must not look like a problem with the order.
    let emailProblem: string | null = null;
    let email = emails.view(await prisma.emailCheck.findUnique({ where: { callId: call.id } }));
    if (body.email && (email.email !== body.email || (!email.verified && !email.sent))) {
      try {
        email = await emails.send(call, body.email);
      } catch (err) {
        emailProblem = err instanceof AppError ? err.message : 'We could not send the code.';
      }
    }
    await alerts.orderSaved(call.id);
    res.json({ ok: true, orderNo, email, emailProblem, customerSeesPage: live.isCustomerConnected(call.id) });
  });

  router.delete('/calls/:id', requireShopAdmin, async (req, res) => {
    // Its items are kept in the stock count. Deleting it would lose them.
    const confirmed = await prisma.request.count({ where: { callId: req.params.id as string, shopId: shopIdOf(req), stage: 'CONFIRMED' } });
    if (confirmed > 0) throw new AppError(409, 'This call has a confirmed order. Mark the order as delivered or cancelled first.');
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
    res.json({ requests: await withEmail(requests) });
  });

  /** Everything for the PDF of one order, the same as the customer gets. */
  router.get('/requests/:id/receipt', async (req, res) => {
    const order = await withDbRetry(() => prisma.request.findFirst({ where: { id: req.params.id, shopId: shopIdOf(req), type: 'ORDER' }, select: { callId: true } }));
    const receipt = order && (await customerOrder(order.callId));
    if (!receipt) throw new AppError(404, 'We could not find this order.');
    res.json({ order: receipt });
  });

  router.patch('/requests/:id', async (req, res) => {
    const change = parse(
      z.union([
        z.object({ stage: z.enum(['NEW', 'CALLED', 'CONFIRMED', 'DELIVERED', 'CANCELLED']) }),
        z.object({ status: z.enum(['OPEN', 'DONE']) }),
        z.object({ take: z.boolean() }),
      ]),
      req.body
    );
    const me = (req as unknown as AuthedRequest).user;
    if ('stage' in change) {
      const order = await moveOrder(me.shopId!, req.params.id, change.stage, me);
      if (order.changed) {
        live.shopChanged(me.shopId!, 'requests');
        live.shopChanged(me.shopId!, 'products');
        await showOrderToCustomer(live, order.callId);
        await alerts.tellCustomer(order.id);
      }
      res.json({ ok: true });
      return;
    }
    const where = { id: req.params.id, shopId: me.shopId!, type: { not: 'ORDER' as const } };
    if ('take' in change) {
      // Only one person can take it, so two people never call the same customer.
      const moved = await prisma.request.updateMany({ where: { ...where, status: 'OPEN', handledById: change.take ? null : me.id }, data: { handledById: change.take ? me.id : null } });
      if (moved.count === 0) {
        notFound(await prisma.request.count({ where }));
        throw new AppError(409, 'Someone else already took this.');
      }
    } else {
      const done = change.status === 'DONE';
      notFound((await prisma.request.updateMany({ where, data: { status: change.status, handledById: done ? me.id : null, handledAt: done ? new Date() : null, remindAt: null } })).count);
    }
    live.shopChanged(me.shopId!, 'requests');
    res.json({ ok: true });
  });

  // ---------- products and answers (everyone reads, admin changes) ----------

  router.get('/products', async (req, res) => {
    const now = new Date();
    const [products, shop] = await withDbRetry(() =>
      Promise.all([
        prisma.product.findMany({ where: { shopId: shopIdOf(req) }, orderBy: [{ category: 'asc' }, { name: 'asc' }], include: { ...photoIds, offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } } } }),
        prisma.shop.findUniqueOrThrow({ where: { id: shopIdOf(req) }, select: { timezone: true } }),
      ])
    );
    res.json({
      products: products.map(({ offers, photos, ...p }) => {
        const q = quote(p, offers, 1, shop.timezone, now);
        // The order form works out larger quantities with the same rule and the server's own prices.
        const steps = offers.map((o) => quote(p, [o], o.minQty, shop.timezone, now)).map((s, i) => ({ minQty: offers[i]!.minQty, priceInr: s.priceInr, text: s.offerText })).filter((s) => s.text);
        return { ...p, free: q.free, available: q.available, oldCount: q.oldCount, offers: steps, photos: photos.map((x) => x.id) };
      }),
    });
  });
  router.post('/products', requireShopAdmin, async (req, res) => {
    const data = parse(productSchema, req.body);
    res.status(201).json({ product: await prisma.product.create({ data: { ...data, shopId: shopIdOf(req) } }) });
  });
  /** Adds many products at once. A product with the same name is updated, so the same file can be used again. */
  router.post('/products/import', requireShopAdmin, async (req, res) => {
    const shopId = shopIdOf(req);
    const { rows } = parse(z.object({ rows: z.array(importSchema).min(1, 'The file has no products.').max(1000, 'Please add up to 1,000 products at a time.') }), req.body);
    const byName = new Map(rows.map((row) => [normalise(row.name), row])); // The last row wins when a name is repeated.
    const existing = new Map((await prisma.product.findMany({ where: { shopId }, select: { id: true, name: true } })).map((p) => [normalise(p.name), p.id]));
    const counts = [...byName].filter(([, row]) => row.stock !== undefined);
    const plain = ({ stock: _, ...row }: (typeof rows)[number]) => row;
    const added = [...byName].filter(([key]) => !existing.has(key)).map(([, row]) => ({ ...plain(row), shopId }));
    const changed = [...byName].filter(([key]) => existing.has(key));
    await prisma.$transaction(
      async (tx) => {
        if (added.length > 0) await tx.product.createMany({ data: added });
        for (const [key, row] of changed) await tx.product.updateMany({ where: { id: existing.get(key)!, shopId }, data: plain(row) });
      },
      { timeout: 60_000 }
    );
    // Counts go through the normal stock change, so each one is in the history.
    const problems: string[] = [];
    if (counts.length > 0) {
      const ids = new Map((await prisma.product.findMany({ where: { shopId }, select: { id: true, name: true } })).map((p) => [normalise(p.name), p.id]));
      const byWhom = (req as unknown as AuthedRequest).user.name;
      for (const [key, row] of counts) {
        try {
          await changeStock({ shopId, productId: ids.get(key)!, reason: 'corrected', quantity: row.stock!, note: 'From a file', byName: byWhom });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          problems.push(`${row.name}: ${err.message}`);
        }
      }
    }
    live.shopChanged(shopId, 'products');
    res.json({ added: added.length, updated: changed.length, problems });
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
    if (await prisma.product.count({ where: { id: req.params.id as string, shopId: shopIdOf(req), held: { gt: 0 } } })) {
      throw new AppError(409, 'Some of this product is kept for confirmed orders. Finish those orders first.');
    }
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
          id: true, name: true, email: true, role: true, isOnline: true, isActive: true, mustChangePassword: true, outsideOk: true, devices: { select: { id: true }, take: 1 }, attendance: { where: { state: { not: 'FINISHED' } }, select: { state: true, punchInAt: true }, take: 1 },
          answeredCalls: { where: { status: 'ANSWERED' }, select: { id: true }, take: 1 },
        },
      })
    );
    res.json({
      people: people.map(({ answeredCalls, isOnline, devices, attendance: work, ...p }) => ({
        ...p,
        work: work[0] ?? null,
        presence: answeredCalls.length > 0 ? 'on-call' : isOnline && (live.isStaffConnected(p.id) || devices.length > 0) ? 'online' : 'offline',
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
    const { resetPassword, ...change } = parse(
      z.object({ role: role.optional(), isActive: z.boolean().optional(), resetPassword: z.boolean().optional(), outsideOk: z.boolean().optional() }),
      req.body
    );
    if (id === me.id && (change.role !== undefined || change.isActive !== undefined || resetPassword)) throw new AppError(400, 'You cannot change your own access. Ask another admin.');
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
      live.disconnectUser(id);
      await prisma.device.deleteMany({ where: { userId: id } });
      if (talking) await engine.dropStaff(talking.id);
      await engine.reviewRinging(me.shopId!);
    }
    // No longer allowed outside: they must punch in again before calls ring.
    if (change.outsideOk === false && (await prisma.shop.count({ where: { id: me.shopId!, attendanceOn: true } }))) await attendance.switchedOn(me.shopId!);
    live.shopChanged(me.shopId!, 'team');
    res.json({ ok: true, temporaryPassword: password });
  });

  // ---------- settings ----------

  const settingsFields = {
    slug: true, name: true, phone: true, description: true, openingHours: true, weeklyHours: true, timezone: true,
    aiEnabled: true, ringSeconds: true, maxDailyCalls: true, status: true, keepDays: true, ringTune: true, callerTune: true, recordCalls: true,
    alertEmails: true, alertAllCalls: true, telegramChatName: true, attendanceOn: true, radiusM: true, bulkQuantity: true, bulkTotalInr: true, ticketHours: true, showMore: true, lat: true,
  } as const;
  /** The shop's own position is only shown as set or not set. */
  const settingsView = <T extends { lat: number | null }>({ lat, ...shop }: T) => ({ ...shop, placeSet: lat !== null });

  router.get('/settings', async (req, res) => {
    res.json({ shop: settingsView(await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: shopIdOf(req) }, select: settingsFields }))) });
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
        alertEmails: z
          .string().max(400)
          .transform((v) => [...new Set(v.split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))])
          .pipe(z.array(z.string().email('Please check the alert email addresses.')).max(3, 'You can use up to 3 alert emails.'))
          .transform((list) => list.join(', '))
          .optional(),
        alertAllCalls: z.boolean().optional(),
        radiusM: z.number().int().min(50, 'The area can be 50 to 300 metres.').max(300, 'The area can be 50 to 300 metres.').optional(),
        bulkQuantity: z.number().int().min(2).max(100_000).nullable().optional(),
        bulkTotalInr: z.number().int().min(1).max(2_000_000_000).nullable().optional(),
        showMore: z.boolean().optional(),
        ticketHours: z.number().int().min(1).max(720).optional(),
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
    res.json({ shop: settingsView(shop) });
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
