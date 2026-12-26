import type { OrderStage, Prisma } from '@prisma/client';
import { prisma } from './db.js';
import { AppError } from './errors.js';

type Tx = Prisma.TransactionClient;
interface Row { id: string; name: string; stock: number | null; held: number }

/** Holds the row until the end of the transaction, so two people never work with the same old number. */
async function lockProduct(tx: Tx, shopId: string, id: string): Promise<Row | undefined> {
  return (await tx.$queryRaw<Row[]>`SELECT "id", "name", "stock", "held" FROM "Product" WHERE "id" = ${id} AND "shopId" = ${shopId} FOR UPDATE`)[0];
}

/**
 * Makes the stock fit the order's step: Confirmed keeps the items, Delivered takes them out, every other step gives them back.
 * If one item is short, nothing at all changes.
 */
export async function settleStock(tx: Tx, order: { id: string; shopId: string; orderNo: number | null }, stage: OrderStage | null, byName: string): Promise<void> {
  const items = await tx.orderItem.findMany({ where: { requestId: order.id, productId: { not: null } }, orderBy: { id: 'asc' } });
  const short: string[] = [];
  // Always in the same sequence, so two orders with the same products cannot block each other.
  for (const productId of [...new Set(items.map((i) => i.productId!))].sort()) {
    const product = await lockProduct(tx, order.shopId, productId);
    if (!product) continue;
    const mine = items.filter((i) => i.productId === productId);
    const sum = (pick: (i: (typeof mine)[number]) => number) => mine.reduce((total, i) => total + pick(i), 0);
    const counted = product.stock !== null;
    const wanted = sum((i) => i.quantity);
    const hold = counted && stage === 'CONFIRMED';
    const take = counted && stage === 'DELIVERED';
    if (counted) {
      const heldByOthers = product.held - sum((i) => i.heldQty);
      const before = product.stock! + sum((i) => i.takenQty);
      if ((hold || take) && before - heldByOthers < wanted) {
        short.push(`${product.name} (${Math.max(0, before - heldByOthers)} free, ${wanted} needed)`);
        continue;
      }
      const stock = before - (take ? wanted : 0);
      await tx.product.update({ where: { id: productId }, data: { stock, held: heldByOthers + (hold ? wanted : 0) } });
      if (stock !== product.stock) {
        await tx.stockChange.create({
          data: {
            shopId: order.shopId, productId, productName: product.name, byName, orderNo: order.orderNo,
            change: stock - product.stock!, stockAfter: stock, reason: stock < product.stock! ? 'sold' : 'returned',
          },
        });
      }
    }
    for (const item of mine) {
      await tx.orderItem.update({ where: { id: item.id }, data: { heldQty: hold ? item.quantity : 0, takenQty: take ? item.quantity : 0 } });
    }
  }
  if (short.length > 0) throw new AppError(409, `Not enough stock: ${short.join(', ')}. Nothing was changed.`);
}

export const STOCK_REASONS = ['received', 'sold', 'returned', 'damaged', 'corrected'] as const;

/** "corrected" means a person counted the shelf: the number is the new stock. All others add or take away. */
export async function changeStock(params: { shopId: string; productId: string; reason: (typeof STOCK_REASONS)[number]; quantity: number; note: string; byName: string }): Promise<{ stock: number; held: number }> {
  return prisma.$transaction(async (tx) => {
    const product = await lockProduct(tx, params.shopId, params.productId);
    if (!product) throw new AppError(404, 'We could not find this product.');
    const counted = params.reason === 'corrected';
    if (product.stock === null && !counted) throw new AppError(409, 'Count this product first. Then you can add or take away.');
    const old = product.stock ?? 0;
    const stock = counted ? params.quantity : old + (params.reason === 'received' || params.reason === 'returned' ? params.quantity : -params.quantity);
    if (stock < product.held) {
      throw new AppError(409, product.held > 0 ? `${product.held} are kept for confirmed orders, so the stock cannot be ${Math.max(0, stock)}.` : 'The stock cannot go below zero.');
    }
    if (stock > 10_000_000) throw new AppError(400, 'This number is too large.');
    await tx.product.update({ where: { id: product.id }, data: { stock, ...(counted ? { checkedAt: new Date() } : {}) } });
    await tx.stockChange.create({
      data: { shopId: params.shopId, productId: product.id, productName: product.name, byName: params.byName, change: stock - old, stockAfter: stock, reason: params.reason, note: params.note },
    });
    return { stock, held: product.held };
  });
}
