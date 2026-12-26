import express, { Router, type Request } from 'express';
import { z } from 'zod';
import type { Parts } from '../app.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import { AppError } from '../errors.js';
import { startOfDay } from '../hours.js';
import { normalise } from '../knowledge.js';
import { requireAuth, requireShopAdmin, requireShopUser, type AuthedRequest } from '../middleware.js';
import { pushKeys } from '../outside.js';
import { addPhoto, MAX_PHOTO_BYTES, sortPhotos } from '../photos.js';
import { changeStock, STOCK_REASONS } from '../stock.js';
import { createTicket, moveTicket } from '../tickets.js';
import { parse } from '../validate.js';
import { phoneField } from './calls.js';
import crypto from 'node:crypto';

const DAY_MS = 86_400_000;
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const placeSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000) });

/** Only the notification services of real browsers, so our server cannot be told to call any other address. */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

/** A day such as "2026-12-31" in the shop's own time zone. */
function dayStart(day: string, timezone: string): Date {
  const noon = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(noon.getTime())) throw new AppError(400, 'Please enter a correct date.');
  // Noon in London is the same date in India, and in every other time zone where a shop can be.
  return startOfDay(timezone, noon);
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please enter a date.');
const offerSchema = z
  .object({ type: z.enum(['FIXED_PRICE', 'PERCENT_OFF']), value: z.coerce.number().int('Use a full number.').min(1, 'Please enter the offer.').max(100_000_000), minQty: z.coerce.number().int().min(1).max(10_000).default(1), from: day, until: day })
  .refine((o) => o.type === 'FIXED_PRICE' || o.value <= 90, 'A discount can be up to 90 percent.')
  .refine((o) => o.until >= o.from, 'The last day must not be before the first day.');

/** The daily work of one shop: attendance, stock, offers, tickets, alerts and files. The shop always comes from the login. */
export function createWorkRouter({ engine, live, outside, alerts, team }: Parts): Router {
  const router = Router();
  router.use(requireAuth, requireShopUser);
  const me = (req: unknown) => (req as AuthedRequest).user;
  const shopIdOf = (req: unknown) => me(req).shopId!;
  const shopOf = (req: unknown) => withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: shopIdOf(req) } }));

  // ---------- calls the AI has now ----------

  router.get('/live-ai', async (req, res) => {
    const calls = await withDbRetry(() =>
      prisma.call.findMany({
        where: { shopId: shopIdOf(req), status: 'AI_ACTIVE' }, orderBy: { createdAt: 'asc' }, take: 10,
        select: { id: true, productName: true, createdAt: true, handledByAi: true, transcript: { orderBy: [{ spokenAt: 'desc' }, { id: 'desc' }], take: 4, select: { id: true, role: true, text: true } } },
      })
    );
    res.json({ calls: calls.map((c) => ({ ...c, transcript: c.transcript.reverse() })) });
  });

  // ---------- notifications ----------

  router.get('/push-key', (_req, res) => {
    res.json({ key: pushKeys.publicKey });
  });
  router.post('/devices', async (req, res) => {
    const body = parse(
      z.object({
        endpoint: z.string().url().max(1000).refine((u) => { const { protocol, hostname } = new URL(u); return protocol === 'https:' && PUSH_HOSTS.test(hostname); }, 'This browser cannot get notifications.'),
        keys: z.object({ p256dh: z.string().regex(/^[\w-]{20,200}=*$/), auth: z.string().regex(/^[\w-]{8,100}=*$/) }),
      }),
      req.body
    );
    const data = { userId: me(req).id, ...body.keys };
    // The same browser can be used by another person later. Then it belongs to them.
    await prisma.device.upsert({ where: { endpoint: body.endpoint }, create: { endpoint: body.endpoint, ...data }, update: data });
    res.json({ ok: true });
  });
  router.post('/devices/remove', async (req, res) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    await prisma.device.deleteMany({ where: { endpoint, userId: me(req).id } });
    res.json({ ok: true });
  });

  // ---------- Telegram ----------

  const telegramCode = (shopId: string) => crypto.createHmac('sha256', config.SESSION_SECRET).update(`telegram:${shopId}`).digest('hex').slice(0, 20);
  router.get('/alerts', async (req, res) => {
    const failed = await prisma.notice.findFirst({ where: { shopId: shopIdOf(req), status: 'FAILED', createdAt: { gt: new Date(Date.now() - 2 * DAY_MS) } }, orderBy: { createdAt: 'desc' }, select: { channel: true, createdAt: true } });
    res.json({ emailOn: outside.emailOn, telegramOn: outside.telegramOn, lastProblem: failed });
  });
  router.post('/telegram/link', requireShopAdmin, async (req, res) => {
    if (!outside.telegramOn) throw new AppError(503, 'Telegram is not set up on the server yet.');
    const bot = await outside.telegramBotName().catch(() => { throw new AppError(502, 'Telegram does not answer. Please try again.'); });
    res.json({ url: `https://t.me/${bot}?startgroup=${telegramCode(shopIdOf(req))}` });
  });
  router.post('/telegram/check', requireShopAdmin, async (req, res) => {
    if (!outside.telegramOn) throw new AppError(503, 'Telegram is not set up on the server yet.');
    const chat = await outside.findTelegramChat(telegramCode(shopIdOf(req))).catch(() => { throw new AppError(502, 'Telegram does not answer. Please try again.'); });
    if (!chat) throw new AppError(404, 'We do not see the group yet. Add the bot to your group first, then check again.');
    const shop = await prisma.shop.update({ where: { id: shopIdOf(req) }, data: { telegramChatId: chat.id, telegramChatName: chat.name }, select: { name: true } });
    await outside.sendTelegram(chat.id, `Alerts of ${shop.name} will come here.`).catch(() => { throw new AppError(502, 'We found the group, but the bot cannot write there. Please allow it to send messages.'); });
    res.json({ name: chat.name });
  });
  router.delete('/telegram', requireShopAdmin, async (req, res) => {
    await prisma.shop.update({ where: { id: shopIdOf(req) }, data: { telegramChatId: null, telegramChatName: null } });
    await prisma.notice.deleteMany({ where: { shopId: shopIdOf(req), channel: 'telegram', status: 'WAITING' } });
    res.json({ ok: true });
  });

  // ---------- attendance ----------

  router.get('/attendance/me', async (req, res) => {
    const shop = await shopOf(req);
    const [now, person] = await Promise.all([team.current(me(req).id), prisma.user.findUniqueOrThrow({ where: { id: me(req).id }, select: { outsideOk: true } })]);
    res.json({ on: shop.attendanceOn, placeSet: shop.lat !== null, outsideOk: person.outsideOk, work: now ? { state: now.state, punchInAt: now.punchInAt, breakStartAt: now.breakStartAt } : null });
  });
  router.post('/attendance/in', async (req, res) => {
    await team.punchIn(me(req), parse(placeSchema, req.body));
    res.json({ ok: true });
  });
  router.post('/attendance/break', async (req, res) => {
    await team.startBreak(me(req));
    res.json({ ok: true });
  });
  router.post('/attendance/back', async (req, res) => {
    await team.endBreak(me(req), parse(placeSchema, req.body));
    res.json({ ok: true });
  });
  router.post('/attendance/out', async (req, res) => {
    await team.punchOut(me(req), parse(z.object({ place: placeSchema.nullish() }), req.body ?? {}).place ?? undefined);
    res.json({ ok: true });
  });
  router.post('/attendance/approve', requireShopAdmin, async (req, res) => {
    await team.approve(shopIdOf(req), parse(z.object({ userId: z.string().max(60) }), req.body).userId);
    res.json({ ok: true });
  });
  router.patch('/attendance/:id', requireShopAdmin, async (req, res) => {
    const body = parse(z.object({ punchInAt: z.coerce.date(), punchOutAt: z.coerce.date().nullable(), reason: text(300, 'Please write the reason.') }), req.body);
    await team.correct(shopIdOf(req), req.params.id as string, body, me(req).name);
    res.json({ ok: true });
  });
  /** One month. Staff see only themselves. */
  router.get('/attendance', async (req, res) => {
    const { month } = parse(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }), req.query);
    const shop = await shopOf(req);
    const [y, m] = month.split('-').map(Number) as [number, number];
    const from = dayStart(`${month}-01`, shop.timezone);
    const to = dayStart(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`, shop.timezone);
    const rows = await withDbRetry(() =>
      prisma.attendance.findMany({
        where: { shopId: shop.id, punchInAt: { gte: from, lt: to }, ...(me(req).role === 'ADMIN' ? {} : { userId: me(req).id }) },
        orderBy: { punchInAt: 'desc' }, take: 2000, include: { user: { select: { name: true } }, fixes: { orderBy: { createdAt: 'asc' } } },
      })
    );
    res.json({ rows });
  });
  /** The admin stands in the shop and presses the button. */
  router.put('/place', requireShopAdmin, async (req, res) => {
    const place = parse(placeSchema, req.body);
    if (place.accuracy > 60) throw new AppError(400, 'This position is not exact enough. Use a phone, stand in the middle of the shop near a window, and try again.');
    await prisma.shop.update({ where: { id: shopIdOf(req) }, data: { lat: place.lat, lng: place.lng } });
    res.json({ ok: true, accuracy: Math.round(place.accuracy) });
  });
  router.put('/attendance-switch', requireShopAdmin, async (req, res) => {
    const { on } = parse(z.object({ on: z.boolean() }), req.body);
    const shop = await shopOf(req);
    if (on && shop.lat === null) throw new AppError(409, 'Set the shop position first.');
    await prisma.shop.update({ where: { id: shop.id }, data: { attendanceOn: on } });
    if (on) await team.switchedOn(shop.id);
    else await prisma.attendance.updateMany({ where: { shopId: shop.id, state: { not: 'FINISHED' } }, data: { state: 'FINISHED', punchOutAt: new Date(), breakStartAt: null, flag: 'auto_closed' } });
    live.shopChanged(shop.id, 'team');
    await engine.reviewRinging(shop.id);
    res.json({ ok: true });
  });

  // ---------- photos ----------

  router.post('/products/:id/photos', requireShopAdmin, express.raw({ type: 'image/jpeg', limit: MAX_PHOTO_BYTES }), async (req, res) => {
    const photo = await addPhoto(shopIdOf(req), req.params.id as string, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    live.shopChanged(shopIdOf(req), 'products');
    res.status(201).json(photo);
  });
  router.put('/products/:id/photos', requireShopAdmin, async (req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().max(60)).min(1).max(5) }), req.body);
    await sortPhotos(shopIdOf(req), req.params.id as string, ids);
    live.shopChanged(shopIdOf(req), 'products');
    res.json({ ok: true });
  });
  router.delete('/photos/:id', requireShopAdmin, async (req, res) => {
    await prisma.productPhoto.deleteMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) } });
    live.shopChanged(shopIdOf(req), 'products');
    res.json({ ok: true });
  });

  // ---------- stock ----------

  router.get('/products/:id/stock', async (req, res) => {
    const changes = await withDbRetry(() => prisma.stockChange.findMany({ where: { productId: req.params.id, shopId: shopIdOf(req) }, orderBy: { createdAt: 'desc' }, take: 100 }));
    res.json({ changes });
  });
  router.post('/products/:id/stock', async (req, res) => {
    const body = parse(z.object({ reason: z.enum(STOCK_REASONS), quantity: z.coerce.number().int('Use a full number.').min(0).max(10_000_000), note: z.string().trim().max(200).default('') }), req.body);
    if (body.reason !== 'corrected' && body.quantity === 0) throw new AppError(400, 'Please enter how many.');
    const result = await changeStock({ ...body, shopId: shopIdOf(req), productId: req.params.id as string, byName: me(req).name });
    live.shopChanged(shopIdOf(req), 'products');
    res.json({ ok: true, ...result });
  });
  router.delete('/products/:id/stock', requireShopAdmin, async (req, res) => {
    const stopped = await prisma.product.updateMany({ where: { id: req.params.id as string, shopId: shopIdOf(req), held: 0 }, data: { stock: null, checkedAt: null } });
    if (stopped.count === 0) throw new AppError(409, 'Some of this product is kept for confirmed orders. Finish those orders first.');
    live.shopChanged(shopIdOf(req), 'products');
    res.json({ ok: true });
  });

  // ---------- offers ----------

  const offerData = (o: z.infer<typeof offerSchema>, timezone: string) => ({
    type: o.type, value: o.value, minQty: o.minQty, startsAt: dayStart(o.from, timezone),
    endsAt: dayStart(new Date(Date.parse(`${o.until}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10), timezone), // The last day still counts.
  });
  const useful = (o: { type: string; value: number }, product: { name: string; priceInr: number }) => {
    if (o.type === 'FIXED_PRICE' && o.value >= product.priceInr) throw new AppError(400, `The offer price of ${product.name} must be lower than its normal price.`);
  };
  router.get('/offers', async (req, res) => {
    const shop = await shopOf(req);
    const offers = await withDbRetry(() => prisma.offer.findMany({ where: { shopId: shop.id, endsAt: { gt: new Date(Date.now() - 30 * DAY_MS) } }, orderBy: [{ endsAt: 'desc' }], include: { product: { select: { name: true, priceInr: true } } }, take: 500 }));
    const now = new Date();
    const local = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: shop.timezone }).format(d);
    res.json({ offers: offers.map((o) => ({ id: o.id, productId: o.productId, product: o.product, type: o.type, value: o.value, minQty: o.minQty, from: local(o.startsAt), until: local(new Date(o.endsAt.getTime() - 1)), state: now < o.startsAt ? 'later' : now < o.endsAt ? 'now' : 'over' })) });
  });
  router.post('/offers', requireShopAdmin, async (req, res) => {
    const { productId, offer } = parse(z.object({ productId: z.string().max(60), offer: offerSchema }), req.body);
    const shop = await shopOf(req);
    const product = await prisma.product.findFirst({ where: { id: productId, shopId: shop.id }, select: { id: true, name: true, priceInr: true } });
    if (!product) throw new AppError(404, 'Please choose a product from the list.');
    useful(offer, product);
    await prisma.offer.create({ data: { shopId: shop.id, productId: product.id, ...offerData(offer, shop.timezone) } });
    live.shopChanged(shop.id, 'products');
    res.status(201).json({ ok: true });
  });
  router.post('/offers/import', requireShopAdmin, async (req, res) => {
    const { rows } = parse(z.object({ rows: z.array(z.object({ product: text(150, 'The product name is missing.'), offer: offerSchema })).min(1, 'The file has no offers.').max(1000) }), req.body);
    const shop = await shopOf(req);
    const products = new Map((await prisma.product.findMany({ where: { shopId: shop.id }, select: { id: true, name: true, priceInr: true } })).map((p) => [normalise(p.name), p]));
    const problems: string[] = [];
    const data = rows.flatMap(({ product: name, offer }) => {
      const product = products.get(normalise(name));
      if (!product) {
        problems.push(`${name}: this product is not in your list.`);
        return [];
      }
      try {
        useful(offer, product);
        return [{ shopId: shop.id, productId: product.id, ...offerData(offer, shop.timezone) }];
      } catch (err) {
        problems.push((err as Error).message);
        return [];
      }
    });
    // The same file used twice must not add the same offer twice.
    const old = await prisma.offer.findMany({ where: { shopId: shop.id, productId: { in: data.map((d) => d.productId) } } });
    const key = (o: (typeof data)[number]) => [o.productId, o.type, o.value, o.minQty, o.startsAt.getTime(), o.endsAt.getTime()].join('|');
    const known = new Set(old.map(key));
    const fresh = data.filter((d) => !known.has(key(d)) && known.add(key(d)));
    await prisma.offer.createMany({ data: fresh });
    live.shopChanged(shop.id, 'products');
    res.json({ added: fresh.length, updated: 0, problems: [...problems, ...(data.length > fresh.length ? [`${data.length - fresh.length} offers were already there.`] : [])] });
  });
  router.delete('/offers/:id', requireShopAdmin, async (req, res) => {
    await prisma.offer.deleteMany({ where: { id: req.params.id as string, shopId: shopIdOf(req) } });
    live.shopChanged(shopIdOf(req), 'products');
    res.json({ ok: true });
  });

  // ---------- answers from a file ----------

  router.post('/answers/import', requireShopAdmin, async (req, res) => {
    const shopId = shopIdOf(req);
    const { rows } = parse(z.object({ rows: z.array(z.object({ question: text(300, 'The question is missing.'), answer: text(1500, 'The answer is missing.'), aliases: z.string().trim().max(500).default('') })).min(1, 'The file has no answers.').max(500) }), req.body);
    const byQuestion = new Map(rows.map((r) => [normalise(r.question), r]));
    const old = new Map((await prisma.faq.findMany({ where: { shopId }, select: { id: true, question: true } })).map((f) => [normalise(f.question), f.id]));
    const added = [...byQuestion].filter(([k]) => !old.has(k)).map(([, r]) => ({ ...r, shopId }));
    const changed = [...byQuestion].filter(([k]) => old.has(k));
    await prisma.$transaction(async (tx) => {
      if (added.length > 0) await tx.faq.createMany({ data: added });
      for (const [k, r] of changed) await tx.faq.updateMany({ where: { id: old.get(k)!, shopId }, data: r });
    }, { timeout: 60_000 });
    res.json({ added: added.length, updated: changed.length, problems: [] });
  });

  // ---------- tickets ----------

  router.get('/tickets', async (req, res) => {
    const { show } = parse(z.object({ show: z.enum(['open', 'solved']).default('open') }), req.query);
    const tickets = await withDbRetry(() =>
      prisma.ticket.findMany({
        where: { shopId: shopIdOf(req), status: show === 'open' ? { not: 'SOLVED' } : 'SOLVED' },
        orderBy: show === 'open' ? { dueAt: 'asc' } : { solvedAt: 'desc' }, take: 200, include: { owner: { select: { id: true, name: true } } },
      })
    );
    res.json({ tickets });
  });
  router.post('/tickets', async (req, res) => {
    const { id, ...body } = parse(z.object({ id: z.string().regex(/^[\w-]{8,60}$/), name: text(100, 'Please enter the customer name.'), phone: phoneField, problem: text(1000, 'Please write what the problem is.') }), req.body);
    const ticket = await createTicket(shopIdOf(req), { ...body, clientId: `staff:${shopIdOf(req)}:${id}`, source: 'staff' });
    if (ticket.isNew) await alerts.ticketSaved(ticket.id);
    live.shopChanged(shopIdOf(req), 'tickets');
    res.status(201).json({ ok: true, number: ticket.number });
  });
  router.patch('/tickets/:id', async (req: Request<{ id: string }>, res) => {
    const { step, note } = parse(z.object({ step: z.enum(['claim', 'waiting', 'back', 'solve', 'reopen']), note: z.string().trim().max(1000).optional() }), req.body);
    await moveTicket(shopIdOf(req), req.params.id, step, me(req), note);
    live.shopChanged(shopIdOf(req), 'tickets');
    res.json({ ok: true });
  });

  // ---------- orders for a file ----------

  /** It holds many customers at once, so only the admin can take it out. */
  router.get('/orders/export', requireShopAdmin, async (req, res) => {
    const body = parse(z.object({ from: day, until: day }), req.query);
    const shop = await shopOf(req);
    const range = offerData({ type: 'FIXED_PRICE', value: 1, minQty: 1, from: body.from, until: body.until }, shop.timezone);
    const orders = await withDbRetry(() =>
      prisma.request.findMany({
        where: { shopId: shop.id, type: 'ORDER', createdAt: { gte: range.startsAt, lt: range.endsAt } }, orderBy: { createdAt: 'asc' }, take: 5000,
        include: { items: { orderBy: { position: 'asc' } }, handledBy: { select: { name: true } }, call: { select: { emailCheck: { select: { email: true, verifiedAt: true } } } } },
      })
    );
    res.json({
      orders: orders.map((o) => ({
        orderNo: o.orderNo, callId: o.callId, createdAt: o.createdAt, stage: o.stage, name: o.name, phone: o.phone, email: o.call.emailCheck?.verifiedAt ? o.call.emailCheck.email : '',
        handledBy: o.handledBy?.name ?? '', totalInr: o.totalInr, items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, priceInr: i.priceInr, offerText: i.offerText })),
      })),
    });
  });

  return router;
}
