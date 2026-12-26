import { Router, type Request } from 'express';
import type { Call } from '@prisma/client';
import { z } from 'zod';
import { agentCallKey, safeEqual } from '../auth.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import type { CallEngine } from '../engine.js';
import { AppError } from '../errors.js';
import { openStatus } from '../hours.js';
import { searchKnowledge } from '../knowledge.js';
import type { Live } from '../live.js';
import { checkOrder, saveOrder, showOrderToCustomer } from '../orders.js';
import { parse } from '../validate.js';
import { phoneField } from './calls.js';

/** Small shops: the AI gets everything at the start, so it can answer even without a lookup. */
const MAX_FACTS = 60;
const LATE_WORDS_MS = 2 * 60_000;

const productFields = { name: true, aliases: true, category: true, priceInr: true, description: true, inStock: true } as const;
const answerFields = { question: true, aliases: true, answer: true } as const;

export function createAgentRouter(engine: CallEngine, live: Live): Router {
  const router = Router({ mergeParams: true });

  /*
   * Two proofs are needed: the shared secret ("I am our AI program") and the call key
   * ("I was sent to this call"). The shop always comes from the call itself, never from the AI.
   */
  router.use('/:callId', async (req, res, next) => {
    const secret = req.headers['x-agent-secret'];
    const key = req.headers['x-call-key'];
    if (
      !config.AGENT_SHARED_SECRET || typeof secret !== 'string' || typeof key !== 'string' ||
      !safeEqual(secret, config.AGENT_SHARED_SECRET) || !safeEqual(key, agentCallKey(req.params.callId))
    ) {
      res.status(401).json({ error: 'Not allowed.' });
      return;
    }
    const call = await withDbRetry(() => prisma.call.findUnique({ where: { id: req.params.callId } }));
    if (!call) throw new AppError(404, 'Call not found.');
    // AI never reads or saves anything from a call that a person answered.
    if (call.answeredById || !call.aiReason) throw new AppError(403, 'This is not an AI call.');
    res.locals.call = call;
    next();
  });

  const active = (call: Call): Call => {
    if (call.status !== 'AI_ACTIVE') throw new AppError(409, 'This call has ended.');
    return call;
  };
  const facts = (shopId: string) =>
    withDbRetry(() =>
      Promise.all([
        prisma.product.findMany({ where: { shopId, isActive: true }, select: productFields, orderBy: { name: 'asc' }, take: 1000 }),
        prisma.faq.findMany({ where: { shopId, isActive: true }, select: answerFields, orderBy: { createdAt: 'asc' }, take: 500 }),
      ])
    );

  router.get('/:callId/context', async (_req, res) => {
    const call = active(res.locals.call as Call);
    const shop = await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: call.shopId } }));
    const [products, answers] = await facts(shop.id);
    const complete = products.length + answers.length <= MAX_FACTS;
    res.json({
      shop: {
        name: shop.name,
        phone: shop.phone,
        description: shop.description,
        openingHours: shop.openingHours,
        openStatus: openStatus(shop.weeklyHours, shop.timezone)?.text ?? null,
      },
      reason: call.aiReason,
      maxDurationSec: call.maxDurationSec,
      complete,
      products: complete ? products : [],
      answers: complete ? answers : [],
      categories: [...new Set(products.map((p) => p.category))].slice(0, 40),
    });
  });

  router.post('/:callId/ready', async (_req, res) => {
    if (!(await engine.aiReady((res.locals.call as Call).id))) throw new AppError(409, 'This call no longer needs the AI.');
    res.json({ ok: true });
  });

  router.post('/:callId/failed', async (_req, res) => {
    await engine.aiFailed((res.locals.call as Call).id);
    res.json({ ok: true });
  });

  router.post('/:callId/finished', async (_req, res) => {
    const call = res.locals.call as Call;
    if (call.status === 'AI_ACTIVE' && call.handledByAi) await engine.finish(call.id, 'ai_finished');
    res.json({ ok: true });
  });

  router.post('/:callId/search', async (req, res) => {
    const call = active(res.locals.call as Call);
    const { query, original } = parse(z.object({ query: z.string().max(200), original: z.string().max(300).default('') }), req.body);
    const [products, answers] = await facts(call.shopId);
    // English first. If that finds nothing, try the customer's own words.
    let found = searchKnowledge(query, products, answers);
    if (original && found.products.length + found.answers.length === 0) found = searchKnowledge(original, products, answers);
    const nothing = found.products.length + found.answers.length === 0;
    res.json({
      found: !nothing,
      products: found.products,
      answers: found.answers,
      categories: nothing ? [...new Set(products.map((p) => p.category))].slice(0, 40) : undefined,
    });
  });

  const lineSchema = z.object({
    id: z.string().min(1).max(100),
    role: z.enum(['customer', 'ai']),
    text: z.string().trim().min(1).max(4000),
    latencyMs: z.number().int().min(0).max(120_000).nullish(),
    spokenAt: z.coerce.date().optional(),
  });
  /** Each line is its own row, so lines that arrive together cannot erase each other. Sending twice is safe. */
  router.post('/:callId/transcript', async (req: Request, res) => {
    const call = res.locals.call as Call;
    if (!call.handledByAi || (call.endedAt && Date.now() - call.endedAt.getTime() > LATE_WORDS_MS)) {
      throw new AppError(409, 'This call has ended.');
    }
    const { lines } = parse(z.object({ lines: z.array(lineSchema).min(1).max(50) }), req.body);
    await withDbRetry(() =>
      prisma.transcriptLine.createMany({
        skipDuplicates: true,
        data: lines.map((l) => ({
          callId: call.id, shopId: call.shopId, clientId: l.id, role: l.role, text: l.text, latencyMs: l.latencyMs ?? null,
          spokenAt: l.spokenAt && Math.abs(l.spokenAt.getTime() - Date.now()) < 3_600_000 ? l.spokenAt : new Date(),
        })),
      })
    );
    res.json({ ok: true });
  });

  const person = { name: z.string().trim().min(1, 'The name is missing.').max(100), phone: phoneField };
  const talking = (call: Call): Call => {
    if (!active(call).handledByAi) throw new AppError(409, 'This call has not started yet.');
    return call;
  };
  const line = z.object({ product: z.string().trim().min(1).max(200), quantity: z.coerce.number().int().min(1).max(10_000) });
  const lines = z.array(line).min(1, 'The order has no items.').max(30);

  /** Prices and the total, before the customer says yes. Nothing is saved. */
  router.post('/:callId/check-order', async (req, res) => {
    const call = active(res.locals.call as Call);
    res.json(await checkOrder(call.shopId, parse(z.object({ items: lines }), req.body).items));
  });

  router.post('/:callId/order', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const body = parse(z.object({ ...person, items: lines.optional(), item: z.string().optional(), quantity: z.coerce.number().optional() }), req.body);
    // The first version of the agent sends one item at a time. It still works until the new agent is deployed.
    let wanted = body.items;
    if (!wanted) {
      const single = parse(line, { product: body.item, quantity: body.quantity });
      const saved = await prisma.orderItem.findMany({ where: { shopId: call.shopId, request: { callId: call.id, clientId: 'order' } }, orderBy: { position: 'asc' } });
      wanted = [...saved.filter((i) => i.name !== single.product).map((i) => ({ product: i.name, quantity: i.quantity })), single];
    }
    const order = await checkOrder(call.shopId, wanted);
    if (!order.ok) {
      res.status(400).json({ error: order.problem });
      return;
    }
    const { orderNo } = await saveOrder(call, { name: body.name, phone: body.phone }, order);
    live.shopChanged(call.shopId, 'requests');
    await showOrderToCustomer(live, call.id);
    res.json({ ok: true, orderNumber: orderNo, items: order.items, totalInr: order.totalInr });
  });

  router.post('/:callId/message', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const { id, ...data } = parse(z.object({ ...person, id: z.string().min(1).max(100), message: z.string().trim().min(1).max(1000) }), req.body);
    const clientId = `message:${id}`;
    await withDbRetry(() =>
      prisma.request.upsert({
        where: { callId_clientId: { callId: call.id, clientId } },
        create: { callId: call.id, shopId: call.shopId, clientId, type: 'MESSAGE', ...data },
        update: data,
      })
    );
    live.shopChanged(call.shopId, 'requests');
    res.json({ ok: true, saved: data });
  });

  return router;
}
