import type { Parts } from '../app.js';
import { Router, type Request } from 'express';
import type { Call } from '@prisma/client';
import { z } from 'zod';
import { agentCallKey, safeEqual } from '../auth.js';
import { config } from '../config.js';
import { prisma, withDbRetry } from '../db.js';
import { customerIdentity } from '../engine.js';
import { AppError } from '../errors.js';
import { openStatus } from '../hours.js';
import { searchKnowledge } from '../knowledge.js';
import { quote, runningOffers } from '../offers.js';
import { shownProducts } from '../photos.js';
import { checkOrder, FIRST_REMINDER_MS, saveOrder, showOrderToCustomer } from '../orders.js';
import { createTicket } from '../tickets.js';
import { parse } from '../validate.js';
import { emailField, phoneField } from './calls.js';

/** Small shops: the AI gets everything at the start, so it can answer even without a lookup. */
const MAX_FACTS = 60;
const LATE_WORDS_MS = 2 * 60_000;

const answerFields = { question: true, aliases: true, answer: true } as const;

export function createAgentRouter({ engine, live, outside, alerts, emails }: Parts): Router {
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
    // AI never reads or saves anything from a call that a person answered. After a person took over, only the last AI words may still arrive.
    const lastWords = req.path === '/transcript' && call.takenOverAt !== null && Date.now() - call.takenOverAt.getTime() < LATE_WORDS_MS;
    if ((call.answeredById && !lastWords) || !call.aiReason) throw new AppError(403, 'This is not an AI call.');
    res.locals.call = call;
    next();
  });

  const active = (call: Call): Call => {
    if (call.status !== 'AI_ACTIVE') throw new AppError(409, 'This call has ended.');
    return call;
  };
  /** What the AI may know. Prices, offers and free stock are worked out here, so the AI only reads them. */
  const facts = async (shopId: string) => {
    const now = new Date();
    const [products, answers, shop] = await withDbRetry(() =>
      Promise.all([
        prisma.product.findMany({ where: { shopId, isActive: true }, include: { offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } }, _count: { select: { photos: true } } }, orderBy: { name: 'asc' }, take: 1000 }),
        prisma.faq.findMany({ where: { shopId, isActive: true }, select: answerFields, orderBy: { createdAt: 'asc' }, take: 500 }),
        prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: { timezone: true } }),
      ])
    );
    const known = products.map((p) => {
      const q = quote(p, p.offers, 1, shop.timezone, now);
      return {
        id: p.id, name: p.name, aliases: p.aliases, category: p.category, priceInr: p.priceInr, description: p.description, inStock: q.available,
        ...(q.free !== null ? { freeStock: q.free } : {}), ...(q.oldCount ? { stockNote: 'Not counted lately. The shop will confirm the stock.' } : {}),
        ...(p._count.photos > 0 ? { hasPhotos: true } : {}),
        offers: runningOffers(p, p.offers, shop.timezone, now),
      };
    });
    return [known, answers] as const;
  };

  router.get('/:callId/context', async (_req, res) => {
    const call = active(res.locals.call as Call);
    const shop = await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: call.shopId } }));
    const [products, answers] = await facts(shop.id);
    const complete = products.length + answers.length <= MAX_FACTS;
    const earlier = await withDbRetry(() => prisma.transcriptLine.findMany({ where: { callId: call.id }, orderBy: [{ spokenAt: 'desc' }, { id: 'desc' }], take: 30, select: { role: true, text: true } }));
    res.json({
      shop: {
        name: shop.name,
        phone: shop.phone,
        description: shop.description,
        openingHours: shop.openingHours,
        openStatus: openStatus(shop.weeklyHours, shop.timezone)?.text ?? null,
      },
      reason: call.aiReason,
      // A second AI in the same call: go on where the first one stopped.
      again: call.aiRestarts > 0 || earlier.length > 0,
      earlier: earlier.reverse(),
      askedAbout: products.find((p) => p.id === call.productId) ?? null,
      emailOn: outside.emailOn,
      customer: customerIdentity(call.id),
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
        // Words that the customer says to a person are never saved as text.
        data: lines.filter((l) => l.role === 'ai' || !call.takenOverAt || (l.spokenAt ?? new Date()) <= call.takenOverAt).map((l) => ({
          callId: call.id, shopId: call.shopId, clientId: l.id, role: l.role, text: l.text, latencyMs: l.latencyMs ?? null,
          spokenAt: l.spokenAt && Math.abs(l.spokenAt.getTime() - Date.now()) < 3_600_000 ? l.spokenAt : new Date(),
        })),
      })
    );
    live.shopChanged(call.shopId, 'ai');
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
    const order = await checkOrder(call.shopId, parse(z.object({ items: lines }), req.body).items);
    res.json(order.ok ? { ...order, items: order.items.map(({ productId: _, ...i }) => i) } : order);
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
    // 409 would tell the AI program that the whole call is over, so a finished order is reported as a normal problem.
    const { orderNo } = await saveOrder(call, { name: body.name, phone: body.phone }, order).catch((err: unknown) => {
      if (err instanceof AppError && err.status === 409) throw new AppError(400, 'The shop already finished this order. Offer to take a message.');
      throw err;
    });
    live.shopChanged(call.shopId, 'requests');
    await showOrderToCustomer(live, call.id);
    await alerts.orderSaved(call.id);
    res.json({ ok: true, orderNumber: orderNo, items: order.items.map(({ productId: _, ...i }) => i), totalInr: order.totalInr, notes: order.notes });
  });

  router.post('/:callId/message', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const { id, ...data } = parse(z.object({ ...person, id: z.string().min(1).max(100), message: z.string().trim().min(1).max(1000) }), req.body);
    const clientId = `message:${id}`;
    const saved = await withDbRetry(() =>
      prisma.request.upsert({
        where: { callId_clientId: { callId: call.id, clientId } },
        create: { callId: call.id, shopId: call.shopId, clientId, type: 'MESSAGE', ...data, remindAt: new Date(Date.now() + FIRST_REMINDER_MS) },
        update: data,
      })
    );
    await alerts.messageSaved(saved.id);
    live.shopChanged(call.shopId, 'requests');
    res.json({ ok: true, saved: data });
  });

  /** A complaint, repair or problem. Saved with its number before the AI says anything more. */
  router.post('/:callId/ticket', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const body = parse(z.object({ ...person, id: z.string().min(1).max(100), problem: z.string().trim().min(1).max(1000) }), req.body);
    const ticket = await createTicket(call.shopId, { callId: call.id, clientId: `${call.id}:${body.id}`, name: body.name, phone: body.phone, problem: body.problem, source: 'ai' });
    if (ticket.isNew) await alerts.ticketSaved(ticket.id);
    live.shopChanged(call.shopId, 'tickets');
    res.json({ ok: true, ticketNumber: ticket.number });
  });

  /** Puts a product with its photos on the customer's screen. */
  router.post('/:callId/show-product', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const { product } = parse(z.object({ product: z.string().trim().min(1).max(200) }), req.body);
    const [products] = await facts(call.shopId);
    const found = products.find((p) => p.name === product) ?? searchKnowledge(product, products, []).products[0];
    const shop = await prisma.shop.findUniqueOrThrow({ where: { id: call.shopId }, select: { id: true, timezone: true } });
    const [shown] = found ? await shownProducts(shop, { id: found.id }) : [];
    if (!shown || shown.photos.length === 0) {
      res.json({ ok: false, problem: 'There are no photos of this product. Describe it in words.' });
      return;
    }
    if (!live.isCustomerConnected(call.id)) {
      res.json({ ok: false, problem: 'The photos could not open on their screen. Describe the product in words.' });
      return;
    }
    live.toCustomer(call.id, 'call:product', { callId: call.id, product: shown });
    res.json({ ok: true, shown: shown.name });
  });

  /** Opens the email box on the customer's screen. The customer checks the address and sends the code themselves. */
  router.post('/:callId/email-box', async (req, res) => {
    const call = talking(res.locals.call as Call);
    const { email } = parse(z.object({ email: z.string().max(200).default('') }), req.body);
    if (!outside.emailOn) {
      res.json({ ok: false, problem: 'This shop does not send emails. The PDF on the call page is enough.' });
      return;
    }
    if (!live.isCustomerConnected(call.id)) {
      res.json({ ok: false, problem: 'The email box could not open on their screen. Go on without email.' });
      return;
    }
    const heard = emailField.safeParse(email.replace(/\s+/g, ''));
    await emails.show(call.id, { ask: true, ...(heard.success ? { suggested: heard.data } : {}) });
    res.json({ ok: true });
  });
  router.get('/:callId/email-status', async (_req, res) => {
    const call = active(res.locals.call as Call);
    const { verified, sent } = emails.view(await withDbRetry(() => prisma.emailCheck.findUnique({ where: { callId: call.id } })));
    res.json({ ok: true, verified, codeSent: sent });
  });

  return router;
}
