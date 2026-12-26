import type { OrderStage, Prisma } from '@prisma/client';
import { prisma, withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { normalise, searchKnowledge } from './knowledge.js';
import type { Live } from './live.js';

export interface OrderLine {
  name: string;
  quantity: number;
  priceInr: number;
  lineTotalInr: number;
}
export type CheckedOrder = { ok: true; items: OrderLine[]; totalInr: number } | { ok: false; problem: string };

const MAX_TOTAL = 2_000_000_000; // The largest amount the database column can hold, rounded down.

/**
 * Turns what the AI heard into real products of this shop.
 * Names, prices, stock and the total all come from the database, so the AI cannot get the sum wrong.
 */
export async function checkOrder(shopId: string, wanted: Array<{ product: string; quantity: number }>): Promise<CheckedOrder> {
  const products = await withDbRetry(() =>
    prisma.product.findMany({
      where: { shopId, isActive: true },
      select: { name: true, aliases: true, category: true, description: true, priceInr: true, inStock: true },
      take: 5000,
    })
  );
  const lines = new Map<string, OrderLine>();
  const unknown: string[] = [];
  const soldOut: string[] = [];
  for (const { product, quantity } of wanted) {
    const key = normalise(product);
    const found = products.find((p) => normalise(p.name) === key) ?? searchKnowledge(product, products, []).products[0];
    if (!found) unknown.push(product);
    else if (!found.inStock) soldOut.push(found.name);
    else {
      const total = (lines.get(found.name)?.quantity ?? 0) + quantity;
      lines.set(found.name, { name: found.name, quantity: total, priceInr: found.priceInr, lineTotalInr: total * found.priceInr });
    }
  }
  if (unknown.length > 0) return { ok: false, problem: `The shop does not list: ${unknown.join(', ')}. Tell the customer, and offer to take a message about it.` };
  if (soldOut.length > 0) return { ok: false, problem: `Out of stock now: ${soldOut.join(', ')}. Tell the customer. Offer to order the other items, or to take a message.` };
  const items = [...lines.values()];
  const totalInr = items.reduce((sum, line) => sum + line.lineTotalInr, 0);
  if (totalInr > MAX_TOTAL) return { ok: false, problem: 'This quantity is too large. Please check the quantity with the customer.' };
  return { ok: true, items, totalInr };
}

const CLIENT_ID = 'order';

/** One call has one order. Saving again replaces its items and keeps its number. */
export async function saveOrder(
  call: { id: string; shopId: string },
  customer: { name: string; phone: string },
  order: { items: Array<Pick<OrderLine, 'name' | 'quantity' | 'priceInr'>>; totalInr: number },
  staff?: { id: string; confirmed: boolean }
): Promise<{ orderNo: number }> {
  const run = () =>
    prisma.$transaction(async (tx) => {
      const where = { callId_clientId: { callId: call.id, clientId: CLIENT_ID } };
      const existing = await tx.request.findUnique({ where, select: { id: true, orderNo: true, stage: true } });
      const items: Prisma.OrderItemUncheckedCreateWithoutRequestInput[] = order.items.map((line, position) => ({
        position, name: line.name, quantity: line.quantity, priceInr: line.priceInr,
      }) as Prisma.OrderItemUncheckedCreateWithoutRequestInput);
      const byStaff: { handledById?: string; stage?: OrderStage } = staff
        ? { handledById: staff.id, stage: staff.confirmed ? 'CONFIRMED' : existing ? (existing.stage ?? 'NEW') : 'NEW' }
        : {};
      if (existing) {
        if (existing.stage === 'DELIVERED' || existing.stage === 'CANCELLED') {
          throw new AppError(409, 'This order is finished. Change its step first, then edit it.');
        }
        await tx.orderItem.deleteMany({ where: { requestId: existing.id } });
        await tx.request.update({ where: { id: existing.id }, data: { ...customer, ...byStaff, totalInr: order.totalInr, items: { create: items } } });
        return { orderNo: existing.orderNo! };
      }
      // The database hands out the number, so two orders at the same moment never share one.
      const shop = await tx.shop.update({ where: { id: call.shopId }, data: { nextOrderNo: { increment: 1 } }, select: { nextOrderNo: true } });
      const orderNo = shop.nextOrderNo - 1;
      await tx.request.create({
        data: {
          callId: call.id, shopId: call.shopId, clientId: CLIENT_ID, type: 'ORDER', stage: 'NEW', orderNo,
          ...customer, ...byStaff, totalInr: order.totalInr, items: { create: items },
        },
      });
      return { orderNo };
    });
  try {
    return await withDbRetry(run);
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    return run(); // The same order arrived twice at once. The second try finds the first and updates it.
  }
}

/** What the customer may see on the call page and in the PDF: only the order of their own call. */
export async function customerOrder(callId: string) {
  const order = await withDbRetry(() =>
    prisma.request.findUnique({
      where: { callId_clientId: { callId, clientId: CLIENT_ID } },
      include: { items: { orderBy: { position: 'asc' }, select: { name: true, quantity: true, priceInr: true } }, shop: { select: { name: true, phone: true, slug: true } } },
    })
  );
  if (!order?.orderNo) return null;
  return {
    orderNo: order.orderNo, callId, stage: order.stage, name: order.name, phone: order.phone, items: order.items, totalInr: order.totalInr,
    createdAt: order.createdAt.toISOString(), updatedAt: order.updatedAt.toISOString(), shop: order.shop,
  };
}

/** Shows the newest order on the customer's page at once. */
export async function showOrderToCustomer(live: Live, callId: string): Promise<void> {
  if (!live.isCustomerConnected(callId)) return;
  const order = await customerOrder(callId);
  if (order) live.toCustomer(callId, 'call:order', order);
}
