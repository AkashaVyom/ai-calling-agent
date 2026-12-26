import type { Prisma } from '@prisma/client';
import { prisma, withDbRetry } from './db.js';
import { AppError } from './errors.js';

export interface NewTicket { callId?: string; clientId: string; name: string; phone: string; problem: string; source: 'ai' | 'form' | 'staff'; ownerId?: string }

/** Saved in one step with its number. The same request sent twice gives the same ticket. */
export async function createTicket(shopId: string, data: NewTicket): Promise<{ id: string; number: number; isNew: boolean }> {
  const find = async () => {
    const old = await withDbRetry(() => prisma.ticket.findUnique({ where: { clientId: data.clientId }, select: { id: true, number: true, shopId: true } }));
    return old && old.shopId === shopId ? { id: old.id, number: old.number, isNew: false } : null;
  };
  const old = await find();
  if (old) return old;
  try {
    return await prisma.$transaction(async (tx) => {
      const shop = await tx.shop.update({ where: { id: shopId }, data: { nextTicketNo: { increment: 1 } }, select: { nextTicketNo: true, ticketHours: true } });
      const dueAt = new Date(Date.now() + shop.ticketHours * 3_600_000);
      const ticket = await tx.ticket.create({ data: { ...data, shopId, number: shop.nextTicketNo - 1, dueAt, remindAt: dueAt, ...(data.ownerId ? { status: 'CLAIMED' } : {}) } });
      return { id: ticket.id, number: ticket.number, isNew: true };
    });
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    const twin = await find();
    if (twin) return twin;
    throw err;
  }
}

export type TicketStep = 'claim' | 'waiting' | 'back' | 'solve' | 'reopen';

/** Only a logged-in person gets here. The AI can open a ticket, but never close one. */
export async function moveTicket(shopId: string, id: string, step: TicketStep, me: { id: string; name: string }, note?: string): Promise<void> {
  const change: Record<TicketStep, { where: Prisma.TicketWhereInput; data: Prisma.TicketUncheckedUpdateManyInput; problem: string }> = {
    claim: { where: { status: 'OPEN' }, data: { status: 'CLAIMED', ownerId: me.id }, problem: 'Someone already took this ticket.' },
    waiting: { where: { status: { in: ['OPEN', 'CLAIMED'] } }, data: { status: 'WAITING_CUSTOMER', ownerId: me.id }, problem: 'This ticket has already changed.' },
    back: { where: { status: { in: ['CLAIMED', 'WAITING_CUSTOMER'] } }, data: { status: 'OPEN', ownerId: null }, problem: 'This ticket has already changed.' },
    solve: { where: { status: { not: 'SOLVED' } }, data: { status: 'SOLVED', solvedNote: note, solvedBy: me.name, solvedAt: new Date(), remindAt: null }, problem: 'This ticket is already solved.' },
    reopen: { where: { status: 'SOLVED' }, data: { status: 'OPEN', ownerId: null, solvedNote: null, solvedBy: null, solvedAt: null, reminders: 0, remindAt: new Date(Date.now() + 24 * 3_600_000) }, problem: 'This ticket is already open.' },
  };
  if (step === 'solve' && !note) throw new AppError(400, 'Please write how you solved it.');
  const { where, data, problem } = change[step];
  if ((await prisma.ticket.updateMany({ where: { ...where, id, shopId }, data })).count > 0) return;
  if (!(await prisma.ticket.findFirst({ where: { id, shopId }, select: { id: true } }))) throw new AppError(404, 'We could not find this ticket.');
  throw new AppError(409, problem);
}
