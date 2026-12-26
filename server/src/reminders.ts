import type { Shop } from '@prisma/client';
import type { Alerts } from './alerts.js';
import { prisma, withDbRetry } from './db.js';
import { nextOpen } from './hours.js';

const SECOND_ORDER_MS = 30 * 60_000;
const SECOND_TICKET_MS = 60 * 60_000;
const AFTER_OPENING_MS = 15 * 60_000;

/** When the shop is closed, a reminder waits until shortly after it opens. */
function closedUntil(shop: Shop, now: Date): Date | null {
  const opens = nextOpen(shop.weeklyHours, shop.timezone, now);
  return opens.getTime() > now.getTime() ? new Date(opens.getTime() + AFTER_OPENING_MS) : null;
}

/** Tells the shop about orders, messages and tickets that nobody has touched: first the staff group, then the owner. */
export function createReminders(alerts: Alerts) {
  return async (now: Date): Promise<Date | null> => {
    const due = { remindAt: { lte: now } };
    const [requests, tickets] = await withDbRetry(() =>
      Promise.all([
        prisma.request.findMany({ where: due, take: 50, include: { shop: true } }),
        prisma.ticket.findMany({ where: due, take: 50, include: { shop: true, owner: { select: { name: true } } } }),
      ])
    );
    for (const r of requests) {
      const untouched = r.status === 'OPEN' && (r.type === 'ORDER' ? r.stage === 'NEW' : !r.handledById);
      const later = untouched ? closedUntil(r.shop, now) : null;
      const step = r.reminders + 1;
      const data = !untouched ? { remindAt: null } : later ? { remindAt: later } : { reminders: step, remindAt: step < 2 ? new Date(now.getTime() + SECOND_ORDER_MS) : null };
      const moved = await prisma.request.updateMany({ where: { id: r.id, remindAt: r.remindAt }, data });
      if (moved.count === 0 || !untouched || later) continue;
      await alerts.remind(r.shop, r.id, r.type === 'ORDER' ? `order ${r.orderNo} is waiting for a call.` : 'a customer is waiting for a call back.', '/app/requests', step);
    }
    for (const t of tickets) {
      const open = t.status !== 'SOLVED';
      const later = open ? closedUntil(t.shop, now) : null;
      const step = t.reminders + 1;
      const data = !open ? { remindAt: null } : later ? { remindAt: later } : { reminders: step, remindAt: step < 2 ? new Date(now.getTime() + SECOND_TICKET_MS) : null };
      const moved = await prisma.ticket.updateMany({ where: { id: t.id, remindAt: t.remindAt }, data });
      if (moved.count === 0 || !open || later) continue;
      await alerts.remind(t.shop, t.id, `ticket ${t.number} is late${t.owner ? `. ${t.owner.name} has it.` : ' and nobody has taken it.'}`, '/app/tickets', step);
    }
    const [a, b] = await Promise.all([
      prisma.request.findFirst({ where: { remindAt: { not: null } }, orderBy: { remindAt: 'asc' }, select: { remindAt: true } }),
      prisma.ticket.findFirst({ where: { remindAt: { not: null } }, orderBy: { remindAt: 'asc' }, select: { remindAt: true } }),
    ]);
    const next = [a?.remindAt, b?.remindAt].filter((d): d is Date => Boolean(d)).map((d) => d.getTime());
    return next.length > 0 ? new Date(Math.min(...next)) : null;
  };
}
