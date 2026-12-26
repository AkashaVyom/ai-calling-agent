import type { Parts } from '../app.js';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { customerCallKey, safeEqual } from '../auth.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import { customerIdentity, isOpen, ringKey, viewOf } from '../engine.js';
import { AppError } from '../errors.js';
import { openStatus } from '../hours.js';
import { cleanPhone } from '../knowledge.js';
import { shownProducts } from '../photos.js';
import { FIRST_REMINDER_MS } from '../orders.js';
import { requireAuth, requireShopUser, type AuthedRequest } from '../middleware.js';
import { createRateLimiter } from '../rateLimit.js';
import { createTicket } from '../tickets.js';
import { parse } from '../validate.js';

const MAX_PART_BYTES = 400 * 1024;
const MAX_CALL_BYTES = 8 * 1024 * 1024;
const LATE_PARTS_MS = 3 * 60_000;
const SHOWCASE = 24;
const EMAIL_LATE_MS = 30 * 60_000;

export const phoneField = z.string().max(40).transform((value, ctx) => {
  const phone = cleanPhone(value);
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'Please enter a 10-digit phone number.' });
    return z.NEVER;
  }
  return phone;
});

export const emailField = z.string().trim().toLowerCase().max(200).email('Please check the email address.');

/** What a shop's customers can see. No login needed, so nothing private belongs here. */
export function createPublicRouter({ engine, outside, emails }: Parts): Router {
  const router = Router();
  const linkLimiter = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 20, what: 'tries' });
  router.get('/shops/:slug', async (req, res) => {
    const shop = await withDbRetry(() => prisma.shop.findUnique({ where: { slug: req.params.slug } }));
    if (!shop) throw new AppError(404, 'We could not find this shop.');
    // A shop's own website may send the customer here from one product. An unknown one is ignored.
    const wanted = typeof req.query.product === 'string' ? req.query.product.slice(0, 60) : '';
    const [asked, showcase] = await Promise.all([wanted ? shownProducts(shop, { id: wanted }) : [], shownProducts(shop, { withPhotos: true, take: SHOWCASE })]);
    res.json({
      product: asked[0] ?? null,
      showcase,
      shop: {
        slug: shop.slug,
        name: shop.name,
        phone: shop.phone,
        openingHours: shop.openingHours,
        description: shop.description,
        openStatus: openStatus(shop.weeklyHours, shop.timezone),
        isPaused: shop.status !== 'ACTIVE',
        aiEnabled: shop.aiEnabled,
        callerTune: shop.callerTune,
        recordCalls: shop.recordCalls,
        emailOn: outside.emailOn,
      },
    });
  });
  /** A phone says that it showed the notification of a ringing call. */
  router.post('/ring-arrived', async (req, res) => {
    const { callId, key } = parse(z.object({ callId: z.string().max(60), key: z.string().max(100) }), req.body);
    if (safeEqual(key, ringKey(callId))) engine.ringArrived(callId);
    res.json({ ok: true });
  });
  router.post('/confirm-email', linkLimiter.middleware(), async (req, res) => {
    res.json(await emails.verifyLink(parse(z.object({ token: z.string().max(200) }), req.body).token));
  });
  /** Product photos. A photo never changes, so browsers and mail programs may keep it. */
  router.get(['/photos/:id', '/photos/:id/small'], async (req, res) => {
    const small = req.path.endsWith('/small');
    const photo = await withDbRetry(() => prisma.productPhoto.findUnique({ where: { id: req.params.id as string }, select: small ? { small: true } : { data: true } }));
    if (!photo) throw new AppError(404, 'We could not find this photo.');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*'); // The receipt draws them, also from a saved copy.
    res.send(Buffer.from(Object.values(photo)[0] as Uint8Array));
  });
  /** Music that a shop uploaded. A tune never changes after upload, so browsers may keep it. */
  router.get('/tunes/:id', async (req, res) => {
    const tune = await withDbRetry(() => prisma.shopTune.findUnique({ where: { id: req.params.id } }));
    if (!tune) throw new AppError(404, 'We could not find this tune.');
    res.setHeader('Content-Type', tune.mime);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('Content-Disposition', 'inline');
    res.send(Buffer.from(tune.data));
  });
  return router;
}

function requireCustomerKey(req: Request<{ id: string }>, res: Response, next: NextFunction): void {
  const key = req.headers['x-call-key'];
  if (typeof key !== 'string' || !safeEqual(key, customerCallKey(req.params.id))) {
    res.status(403).json({ error: 'You cannot change this call.' });
    return;
  }
  next();
}

export function createCallsRouter({ engine, live, media, alerts, emails }: Parts): Router {
  const router = Router();
  const startLimiter = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: config.CALL_RATE_LIMIT_PER_10MIN, what: 'calls from your connection' });
  const codeLimiter = createRateLimiter({ windowMs: 60 * 60_000, maxRequests: 12, what: 'codes' });
  const formLimiter = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 10, what: 'messages' });

  // ---------- customer (needs the key of this one call) ----------

  router.post('/start', startLimiter.middleware(), async (req, res) => {
    const body = parse(z.object({ shopSlug: z.string().min(1).max(80), customerName: z.string().trim().max(80).optional(), sawRecordingNotice: z.boolean().default(false), productId: z.string().max(60).optional() }), req.body);
    res.json(await engine.start({ slug: body.shopSlug, customerName: body.customerName, sawRecordingNotice: body.sawRecordingNotice, productId: body.productId }));
  });

  /** The page was refreshed: say where the call is, and let the customer back in. */
  router.post('/:id/resume', requireCustomerKey, async (req, res) => {
    const call = await withDbRetry(() => prisma.call.findUnique({ where: { id: req.params.id } }));
    if (!call) throw new AppError(404, 'We could not find this call.');
    const access = isOpen(call)
      ? await media.createToken({ roomName: call.roomName, identity: customerIdentity(call.id), name: call.customerName ?? 'Customer' })
      : { token: null, serverUrl: null };
    res.json({ state: viewOf(call), ...access });
  });

  router.post('/:id/hangup', requireCustomerKey, async (req, res) => {
    const { wantsMessage } = parse(z.object({ wantsMessage: z.boolean().default(false) }), req.body);
    await engine.finish(req.params.id, wantsMessage ? 'customer_wants_message' : 'customer_hangup');
    res.json({ ok: true });
  });

  router.post('/:id/message', requireCustomerKey, formLimiter.middleware(), async (req, res) => {
    const body = parse(
      z.object({
        name: z.string().trim().min(1, 'Please enter your name.').max(100),
        phone: phoneField,
        message: z.string().trim().min(1, 'Please write a short message.').max(1000),
        /** A complaint or repair becomes a ticket, so it gets a number and a due time. */
        kind: z.enum(['message', 'problem']).default('message'),
      }),
      req.body
    );
    const call = await withDbRetry(() => prisma.call.findUnique({ where: { id: req.params.id } }));
    if (!call) throw new AppError(404, 'We could not find this call.');
    const { kind, ...data } = body;
    if (kind === 'problem') {
      const ticket = await createTicket(call.shopId, { callId: call.id, clientId: `${call.id}:form`, name: data.name, phone: data.phone, problem: data.message, source: 'form' });
      if (ticket.isNew) await alerts.ticketSaved(ticket.id);
      live.shopChanged(call.shopId, 'tickets');
      res.json({ ok: true, ticketNumber: ticket.number });
      return;
    }
    // One form per call: sending it twice updates the same request instead of adding another.
    const saved = await withDbRetry(() =>
      prisma.request.upsert({
        where: { callId_clientId: { callId: call.id, clientId: 'form' } },
        create: { callId: call.id, shopId: call.shopId, clientId: 'form', type: 'CALLBACK', ...data, remindAt: new Date(Date.now() + FIRST_REMINDER_MS) },
        update: data,
      })
    );
    await alerts.messageSaved(saved.id);
    live.shopChanged(call.shopId, 'requests');
    res.json({ ok: true });
  });

  // The customer types the address and the code on their own screen.
  const callOf = async (id: string) => {
    const call = await withDbRetry(() => prisma.call.findUnique({ where: { id }, select: { id: true, shopId: true, endedAt: true } }));
    if (!call || (call.endedAt && Date.now() - call.endedAt.getTime() > EMAIL_LATE_MS)) throw new AppError(409, 'This call ended some time ago.');
    return call;
  };
  router.post('/:id/email', requireCustomerKey, codeLimiter.middleware(), async (req, res) => {
    const { email } = parse(z.object({ email: emailField }), req.body);
    res.json(await emails.send(await callOf(req.params.id), email));
  });
  router.post('/:id/email/verify', requireCustomerKey, async (req, res) => {
    const { code } = parse(z.object({ code: z.string().transform((c) => c.replace(/\s/g, '')).pipe(z.string().regex(/^\d{6}$/, 'The code has 6 digits.')) }), req.body);
    res.json(await emails.verify(await callOf(req.params.id), code));
  });

  // ---------- staff (needs login, and only for their own shop) ----------

  const staff = Router({ mergeParams: true });
  staff.use(requireAuth, requireShopUser);
  staff.post('/accept', async (req: Request<{ id: string }>, res) => {
    res.json(await engine.accept((req as unknown as AuthedRequest).user, req.params.id));
  });
  staff.post('/take-over', async (req: Request<{ id: string }>, res) => {
    res.json(await engine.takeOver((req as unknown as AuthedRequest).user, req.params.id));
  });
  /** Shows a product with its photos on the customer's screen while they talk. */
  staff.post('/show', async (req: Request<{ id: string }>, res) => {
    const user = (req as unknown as AuthedRequest).user;
    const { productId } = parse(z.object({ productId: z.string().max(60) }), req.body);
    const call = await withDbRetry(() => prisma.call.findFirst({ where: { id: req.params.id, shopId: user.shopId!, answeredById: user.id, status: 'ANSWERED' }, include: { shop: { select: { id: true, timezone: true } } } }));
    if (!call) throw new AppError(409, 'This call has ended.');
    const [product] = await shownProducts(call.shop, { id: productId });
    if (!product) throw new AppError(404, 'We could not find this product.');
    if (!live.isCustomerConnected(call.id)) throw new AppError(409, 'The customer\'s page is not open right now.');
    live.toCustomer(call.id, 'call:product', { callId: call.id, product });
    res.json({ ok: true });
  });
  staff.post('/decline', async (req: Request<{ id: string }>, res) => {
    await engine.decline((req as unknown as AuthedRequest).user, req.params.id);
    res.json({ ok: true });
  });
  staff.post('/rejoin', async (req: Request<{ id: string }>, res) => {
    res.json(await engine.staffAccess((req as unknown as AuthedRequest).user, req.params.id));
  });
  staff.post('/end', async (req: Request<{ id: string }>, res) => {
    const user = (req as unknown as AuthedRequest).user;
    const mine = await withDbRetry(() =>
      prisma.call.findFirst({ where: { id: req.params.id, shopId: user.shopId!, answeredById: user.id }, select: { id: true } })
    );
    if (!mine) throw new AppError(404, 'We could not find this call.');
    await engine.finish(mine.id, 'staff_hangup');
    res.json({ ok: true });
  });
  /**
   * The staff member's browser sends the sound in small parts.
   * Accepted only from the person who answered, only for a call that may be recorded, and only until shortly after it ends.
   */
  staff.post(
    '/recording/:session/:seq',
    express.raw({ type: 'application/octet-stream', limit: MAX_PART_BYTES }),
    async (req: Request<{ id: string; session: string; seq: string }>, res) => {
      const user = (req as unknown as AuthedRequest).user;
      const { session, seq, mime } = parse(
        z.object({ session: z.string().regex(/^[a-z0-9-]{8,40}$/), seq: z.coerce.number().int().min(0).max(299), mime: z.enum(['audio/webm', 'audio/mp4', 'audio/ogg']) }),
        { ...req.params, mime: req.query.mime }
      );
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const call = await withDbRetry(() =>
        prisma.call.findFirst({ where: { id: req.params.id, shopId: user.shopId!, recordingAllowed: true, OR: [{ answeredById: user.id }, { droppedStaffIds: { has: user.id } }] } })
      );
      if (!call || (call.endedAt && Date.now() - call.endedAt.getTime() > LATE_PARTS_MS)) throw new AppError(409, 'This call cannot be recorded.');
      if (data.length === 0) throw new AppError(400, 'There is no sound in this part.');
      const [size] = await prisma.$queryRaw<Array<{ bytes: bigint | null }>>`
        SELECT sum(octet_length(c."data")) AS bytes FROM "RecordingChunk" c JOIN "Recording" r ON r."id" = c."recordingId" WHERE r."callId" = ${call.id}`;
      if (Number(size?.bytes ?? 0) + data.length > MAX_CALL_BYTES) throw new AppError(413, 'This recording is too long.');
      const key = { callId_sessionId: { callId: call.id, sessionId: session } };
      // Two parts may arrive together, so "add it if it is not there" must be one database step.
      await withDbRetry(() => prisma.recording.createMany({ data: [{ callId: call.id, shopId: call.shopId, sessionId: session, userId: user.id, mime }], skipDuplicates: true }));
      const recording = await prisma.recording.findUniqueOrThrow({ where: key, select: { id: true, userId: true } });
      if (recording.userId !== user.id) throw new AppError(409, 'This call cannot be recorded.');
      // Sending a part twice is safe.
      await withDbRetry(() => prisma.recordingChunk.createMany({ data: [{ recordingId: recording.id, seq, data: new Uint8Array(data) }], skipDuplicates: true }));
      if (seq === 0) live.shopChanged(call.shopId, 'calls');
      res.json({ ok: true });
    }
  );
  router.use('/:id/staff', staff);

  return router;
}
