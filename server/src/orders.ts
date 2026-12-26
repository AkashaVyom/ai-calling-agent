import type { OrderStage, Prisma } from '@prisma/client';
import { prisma, withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { normalise, searchKnowledge } from './knowledge.js';
import { config } from './config.js';
import type { Live } from './live.js';
import { quote } from './offers.js';
import { moreProducts } from './photos.js';
import { settleStock } from './stock.js';

export interface OrderLine {
  name: string;
  quantity: number;
  priceInr: number;
  lineTotalInr: number;
  productId: string | null;
  listPriceInr: number | null;
  offerText: string | null;
}
export type CheckedOrder = { ok: true; items: OrderLine[]; totalInr: number; notes: string[] } | { ok: false; problem: string };

const MAX_TOTAL = 2_000_000_000; // The largest amount the database column can hold, rounded down.
export const FIRST_REMINDER_MS = 30 * 60_000;

/**
 * Turns what the AI heard into real products of this shop.
 * Names, prices, offers, stock and the total all come from the database, so the AI cannot get the sum wrong.
 */
export async function checkOrder(shopId: string, wanted: Array<{ product: string; quantity: number }>): Promise<CheckedOrder> {
  const now = new Date();
  const [products, shop] = await withDbRetry(() =>
    Promise.all([
      prisma.product.findMany({ where: { shopId, isActive: true }, include: { offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } } }, take: 5000 }),
      prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: { timezone: true } }),
    ])
  );
  const quantities = new Map<(typeof products)[number], number>();
  const unknown: string[] = [];
  for (const { product, quantity } of wanted) {
    const key = normalise(product);
    const found = products.find((p) => normalise(p.name) === key) ?? searchKnowledge(product, products, []).products[0];
    if (found) quantities.set(found, (quantities.get(found) ?? 0) + quantity);
    else unknown.push(product);
  }
  const items: OrderLine[] = [];
  const soldOut: string[] = [];
  const notes: string[] = [];
  for (const [product, quantity] of quantities) {
    const q = quote(product, product.offers, quantity, shop.timezone, now);
    if (!q.available) {
      soldOut.push(product.name);
      continue;
    }
    if (q.free !== null && q.free < quantity) notes.push(`${product.name}: only ${q.free} free now, not ${quantity}. Tell the customer. The shop will confirm the rest.`);
    else if (q.oldCount) notes.push(`${product.name}: the stock was not counted lately. Say that the shop will confirm it.`);
    items.push({
      name: product.name, quantity, priceInr: q.priceInr, lineTotalInr: q.priceInr * quantity, productId: product.id,
      listPriceInr: q.offerText ? q.listPriceInr : null, offerText: q.offerText,
    });
  }
  if (unknown.length > 0) return { ok: false, problem: `The shop does not list: ${unknown.join(', ')}. Tell the customer, and offer to take a message about it.` };
  if (soldOut.length > 0) return { ok: false, problem: `Out of stock now: ${soldOut.join(', ')}. Tell the customer. Offer to order the other items, or to take a message.` };
  const totalInr = items.reduce((sum, line) => sum + line.lineTotalInr, 0);
  if (totalInr > MAX_TOTAL) return { ok: false, problem: 'This quantity is too large. Please check the quantity with the customer.' };
  return { ok: true, items, totalInr, notes };
}

/** A person may type any name and price. A name that is in the product list is joined to that product, so its stock counts. */
export async function staffLines(shopId: string, typed: Array<{ name: string; quantity: number; priceInr: number }>): Promise<{ items: OrderLine[]; totalInr: number }> {
  const now = new Date();
  const [products, shop] = await Promise.all([
    prisma.product.findMany({ where: { shopId }, include: { offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } } } }),
    prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: { timezone: true } }),
  ]);
  const byName = new Map(products.map((p) => [normalise(p.name), p]));
  const items = typed.map((line) => {
    const product = byName.get(normalise(line.name));
    const q = product && quote(product, product.offers, line.quantity, shop.timezone, now);
    const offer = q?.offerText && q.priceInr === line.priceInr ? q : null;
    return { ...line, lineTotalInr: line.priceInr * line.quantity, productId: product?.id ?? null, listPriceInr: offer?.listPriceInr ?? null, offerText: offer?.offerText ?? null };
  });
  const totalInr = items.reduce((sum, i) => sum + i.lineTotalInr, 0);
  if (totalInr > MAX_TOTAL) throw new AppError(400, 'This total is too large. Please check the quantities.');
  return { items, totalInr };
}

const CLIENT_ID = 'order';

/** One call has one order. Saving again replaces its items and keeps its number. */
export async function saveOrder(
  call: { id: string; shopId: string },
  customer: { name: string; phone: string },
  order: { items: OrderLine[]; totalInr: number },
  staff?: { id: string; name: string; confirmed: boolean }
): Promise<{ id: string; orderNo: number; bulk: boolean }> {
  const run = () =>
    prisma.$transaction(async (tx) => {
      const where = { callId_clientId: { callId: call.id, clientId: CLIENT_ID } };
      const found = await tx.request.findUnique({ where, select: { id: true } });
      // Wait for anyone else who is changing this order, then read it again.
      if (found) await tx.$queryRaw`SELECT "id" FROM "Request" WHERE "id" = ${found.id} FOR UPDATE`;
      const existing = found && (await tx.request.findUnique({ where: { id: found.id }, select: { id: true, orderNo: true, stage: true } }));
      const items = order.items.map((line, position) => ({
        position, name: line.name, quantity: line.quantity, priceInr: line.priceInr, listPriceInr: line.listPriceInr, offerText: line.offerText, productId: line.productId,
      })) as Prisma.OrderItemUncheckedCreateWithoutRequestInput[];
      const limits = await tx.shop.findUniqueOrThrow({ where: { id: call.shopId }, select: { bulkQuantity: true, bulkTotalInr: true } });
      const pieces = order.items.reduce((sum, i) => sum + i.quantity, 0);
      const bulk = (limits.bulkQuantity !== null && pieces >= limits.bulkQuantity) || (limits.bulkTotalInr !== null && order.totalInr >= limits.bulkTotalInr);
      // The AI can never confirm. When it changes a confirmed order, a person must look at it again.
      const old = existing?.stage ?? 'NEW';
      const stage: OrderStage = staff ? (staff.confirmed ? 'CONFIRMED' : old) : old === 'CONFIRMED' ? 'NEW' : old;
      const data = { ...customer, stage, bulk, totalInr: order.totalInr, ...(staff ? { handledById: staff.id } : {}), remindAt: stage === 'NEW' ? new Date(Date.now() + FIRST_REMINDER_MS) : null, reminders: 0 };
      const by = staff?.name ?? 'AI';
      if (existing) {
        if (existing.stage === 'DELIVERED' || existing.stage === 'CANCELLED') {
          throw new AppError(409, 'This order is finished. Change its step first, then edit it.');
        }
        const key = { id: existing.id, shopId: call.shopId, orderNo: existing.orderNo };
        await settleStock(tx, key, 'NEW', by); // Give the old items back before they are replaced.
        await tx.orderItem.deleteMany({ where: { requestId: existing.id } });
        await tx.request.update({ where: { id: existing.id }, data: { ...data, items: { create: items } } });
        await settleStock(tx, key, stage, by);
        return { id: existing.id, orderNo: existing.orderNo!, bulk };
      }
      // The database hands out the number, so two orders at the same moment never share one.
      const shop = await tx.shop.update({ where: { id: call.shopId }, data: { nextOrderNo: { increment: 1 } }, select: { nextOrderNo: true } });
      const orderNo = shop.nextOrderNo - 1;
      const { id } = await tx.request.create({ data: { callId: call.id, shopId: call.shopId, clientId: CLIENT_ID, type: 'ORDER', orderNo, ...data, items: { create: items } } });
      await settleStock(tx, { id, shopId: call.shopId, orderNo }, stage, by);
      return { id, orderNo, bulk };
    });
  try {
    return await withDbRetry(run);
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    return run(); // The same order arrived twice at once. The second try finds the first and updates it.
  }
}

/** Moves an order to another step. Stock follows in the same transaction. */
export async function moveOrder(shopId: string, id: string, stage: OrderStage, by: { id: string; name: string }): Promise<{ id: string; callId: string; changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Request" WHERE "id" = ${id} AND "shopId" = ${shopId} FOR UPDATE`;
    const order = await tx.request.findFirst({ where: { id, shopId, type: 'ORDER' }, select: { id: true, shopId: true, callId: true, orderNo: true, stage: true } });
    if (!order) throw new AppError(404, 'We could not find this. It may have been removed.');
    if (order.stage === stage) return { id, callId: order.callId, changed: false };
    await settleStock(tx, order, stage, by.name);
    const done = stage === 'DELIVERED' || stage === 'CANCELLED';
    await tx.request.update({
      where: { id },
      data: { stage, status: done ? 'DONE' : 'OPEN', handledById: stage === 'NEW' ? null : by.id, handledAt: done ? new Date() : null, remindAt: null },
    });
    return { id, callId: order.callId, changed: true };
  });
}

/** What the customer may see on the call page and in the PDF: only the order of their own call. */
export async function customerOrder(callId: string) {
  const order = await withDbRetry(() =>
    prisma.request.findUnique({
      where: { callId_clientId: { callId, clientId: CLIENT_ID } },
      include: { items: { orderBy: { position: 'asc' }, select: { name: true, quantity: true, priceInr: true, offerText: true } }, shop: { select: { name: true, phone: true, slug: true } } },
    })
  );
  if (!order?.orderNo) return null;
  return {
    orderNo: order.orderNo, callId, stage: order.stage, name: order.name, phone: order.phone, items: order.items, totalInr: order.totalInr,
    createdAt: order.createdAt.toISOString(), updatedAt: order.updatedAt.toISOString(), shop: order.shop,
    more: order.stage === 'CANCELLED' ? [] : await moreProducts(order.shopId, order.items.map((i) => i.name)), brandPhone: config.BRAND_PHONE ?? null,
  };
}

/** Shows the newest order on the customer's page at once. */
export async function showOrderToCustomer(live: Live, callId: string): Promise<void> {
  if (!live.isCustomerConnected(callId)) return;
  const order = await customerOrder(callId);
  if (order) live.toCustomer(callId, 'call:order', order);
}
