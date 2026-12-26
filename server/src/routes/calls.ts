import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { customerCallKey, safeEqual } from '../auth.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import { customerIdentity, isOpen, viewOf, type CallEngine } from '../engine.js';
import { AppError } from '../errors.js';
import { openStatus } from '../hours.js';
import { cleanPhone } from '../knowledge.js';
import type { Live } from '../live.js';
import type { Media } from '../livekit.js';
import { requireAuth, requireShopUser, type AuthedRequest } from '../middleware.js';
import { createRateLimiter } from '../rateLimit.js';
import { parse } from '../validate.js';

const MAX_PART_BYTES = 400 * 1024;
const MAX_CALL_BYTES = 8 * 1024 * 1024;
const LATE_PARTS_MS = 3 * 60_000;

export const phoneField = z.string().max(40).transform((value, ctx) => {
  const phone = cleanPhone(value);
  if (!phone) {
    ctx.addIssue({ code: 'custom', message: 'Please enter a 10-digit phone number.' });
    return z.NEVER;
  }
  return phone;
});

/** What a shop's customers can see. No login needed, so nothing private belongs here. */
export function createPublicRouter(): Router {
  const router = Router();
  router.get('/shops/:slug', async (req, res) => {
    const shop = await withDbRetry(() => prisma.shop.findUnique({ where: { slug: req.params.slug } }));
    if (!shop) throw new AppError(404, 'We could not find this shop.');
    res.json({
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
      },
    });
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

export function createCallsRouter(engine: CallEngine, live: Live, media: Media): Router {
  const router = Router();
  const startLimiter = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: config.CALL_RATE_LIMIT_PER_10MIN, what: 'calls from your connection' });
  const formLimiter = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 10, what: 'messages' });

  // ---------- customer (needs the key of this one call) ----------

  router.post('/start', startLimiter.middleware(), async (req, res) => {
    const body = parse(z.object({ shopSlug: z.string().min(1).max(80), customerName: z.string().trim().max(80).optional(), sawRecordingNotice: z.boolean().default(false) }), req.body);
    res.json(await engine.start({ slug: body.shopSlug, customerName: body.customerName, sawRecordingNotice: body.sawRecordingNotice }));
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
      }),
      req.body
    );
    const call = await withDbRetry(() => prisma.call.findUnique({ where: { id: req.params.id } }));
    if (!call) throw new AppError(404, 'We could not find this call.');
    // One form per call: sending it twice updates the same request instead of adding another.
    await withDbRetry(() =>
      prisma.request.upsert({
        where: { callId_clientId: { callId: call.id, clientId: 'form' } },
        create: { callId: call.id, shopId: call.shopId, clientId: 'form', type: 'CALLBACK', ...body },
        update: body,
      })
    );
    live.shopChanged(call.shopId, 'requests');
    res.json({ ok: true });
  });

  // ---------- staff (needs login, and only for their own shop) ----------

  const staff = Router({ mergeParams: true });
  staff.use(requireAuth, requireShopUser);
  staff.post('/accept', async (req: Request<{ id: string }>, res) => {
    res.json(await engine.accept((req as unknown as AuthedRequest).user, req.params.id));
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
        prisma.call.findFirst({ where: { id: req.params.id, shopId: user.shopId!, answeredById: user.id, recordingAllowed: true } })
      );
      if (!call || (call.endedAt && Date.now() - call.endedAt.getTime() > LATE_PARTS_MS)) throw new AppError(409, 'This call cannot be recorded.');
      if (data.length === 0) throw new AppError(400, 'There is no sound in this part.');
      const [size] = await prisma.$queryRaw<Array<{ bytes: bigint | null }>>`
        SELECT sum(octet_length(c."data")) AS bytes FROM "RecordingChunk" c JOIN "Recording" r ON r."id" = c."recordingId" WHERE r."callId" = ${call.id}`;
      if (Number(size?.bytes ?? 0) + data.length > MAX_CALL_BYTES) throw new AppError(413, 'This recording is too long.');
      const key = { callId_sessionId: { callId: call.id, sessionId: session } };
      // Two parts may arrive together, so "add it if it is not there" must be one database step.
      await withDbRetry(() => prisma.recording.createMany({ data: [{ callId: call.id, shopId: call.shopId, sessionId: session, mime }], skipDuplicates: true }));
      const recording = await prisma.recording.findUniqueOrThrow({ where: key, select: { id: true } });
      // Sending a part twice is safe.
      await withDbRetry(() => prisma.recordingChunk.createMany({ data: [{ recordingId: recording.id, seq, data: new Uint8Array(data) }], skipDuplicates: true }));
      if (seq === 0) live.shopChanged(call.shopId, 'calls');
      res.json({ ok: true });
    }
  );
  router.use('/:id/staff', staff);

  return router;
}
