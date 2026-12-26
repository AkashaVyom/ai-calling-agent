import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { config, webAddress } from './config.js';
import { prisma, withDbRetry } from './db.js';
import { callCode, escapeHtml, formatRupees } from './format.js';
import type { Jobs } from './jobs.js';
import type { Live } from './live.js';
import { makeOrderPdf } from './orderPdf.js';
import { moreProducts, type MoreProduct } from './photos.js';
import { BRAND_SITE } from './receipt.js';
import { PermanentProblem, type Outside } from './outside.js';

const WAITS_MIN = [1, 5, 30, 120, 360]; // After each failed try. Then we stop and show the problem.
const MISSED_WAIT_MS = 90_000; // The caller may still be writing a message.
const ACCIDENT_MS = 5_000;

const link = (path: string) => `${webAddress}${path}`;

/** One simple look for all emails. Everything that a person typed must already be escaped. */
export function emailPage(title: string, body: string, footer: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:Arial,'Noto Sans Telugu','Noto Sans Devanagari',sans-serif;color:#080b12">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px">
<tr><td style="padding:22px 28px;background:#080b12;border-radius:12px 12px 0 0;color:#ffffff;font-size:20px;font-weight:bold">${title}</td></tr>
<tr><td style="padding:26px 28px;font-size:16px;line-height:1.6">${body}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e2e8f0;color:#526077;font-size:13px;line-height:1.5">${footer}</td></tr>
${MARK}
</table></td></tr></table></body></html>`;
}
/** Our mark on every email, like the band on the PDF. */
const MARK = `<tr><td style="padding:18px 28px;background:#080b12;border-radius:0 0 12px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="52"><img src="${webAddress}/icon-192.png" width="42" height="42" alt="" style="display:block;border:0"></td>
<td style="color:#ffffff;font-size:18px;font-weight:bold;line-height:1.3">Dhwani<br><span style="color:#a9b6c9;font-size:13px;font-weight:normal">by AkashaVyom Labs</span></td>
</tr><tr><td colspan="2" style="padding-top:12px;color:#ffffff;font-size:14px;line-height:1.5">Do you have a shop? Our AI answers your calls too.<br><a href="${config.BRAND_PHONE ? `tel:${config.BRAND_PHONE.replace(/[^\d+]/g, '')}` : `https://${BRAND_SITE}`}" style="color:#7db4ff;font-weight:bold;text-decoration:none">${config.BRAND_PHONE ? `Call ${config.BRAND_PHONE}` : BRAND_SITE}</a></td>
</tr></table></td></tr>`;

function moreTable(shop: { name: string; slug: string }, more: MoreProduct[]): string {
  if (more.length === 0) return '';
  const cell = (m: MoreProduct) => {
    const url = `${webAddress}/call/${shop.slug}?product=${m.id}`;
    const photo = m.photo && config.RENDER_EXTERNAL_URL ? `<img src="${config.RENDER_EXTERNAL_URL}/api/public/photos/${m.photo}/small" width="150" alt="" style="display:block;width:100%;max-width:150px;border:0;border-radius:8px;margin-bottom:8px">` : '';
    return `<td width="33%" valign="top" style="padding-right:10px;font-size:14px;line-height:1.4"><a href="${url}" style="color:#080b12;text-decoration:none">${photo}<strong>${escapeHtml(m.name)}</strong><br><span style="color:#1d4ed8;font-weight:bold">${formatRupees(m.priceInr)}</span>${m.listPriceInr ? ` <s style="color:#526077;font-size:12px">${formatRupees(m.listPriceInr)}</s>` : ''}</a></td>`;
  };
  return `<p style="margin:30px 0 12px;padding-top:22px;border-top:1px solid #e2e8f0;font-size:17px;font-weight:bold">More from ${escapeHtml(shop.name)}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${more.map(cell).join('')}</tr></table><p style="margin:14px 0 0;font-size:14px;color:#526077">Tap a product to call the shop about it, free, from your browser.</p>`;
}
const button = (href: string, label: string) => `<p style="margin:22px 0 0"><a href="${href}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2563eb;color:#ffffff;font-weight:bold;text-decoration:none">${label}</a></p>`;

function itemsTable(items: Array<{ name: string; quantity: number; priceInr: number | null; offerText: string | null }>, total: number | null): string {
  const row = (left: string, right: string, bold = false) =>
    `<tr><td style="padding:8px 0;border-top:1px solid #e2e8f0${bold ? ';font-weight:bold' : ''}">${left}</td><td align="right" style="padding:8px 0;border-top:1px solid #e2e8f0;white-space:nowrap${bold ? ';font-weight:bold' : ''}">${right}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;font-size:15px">${items
    .map((i) => row(`${i.quantity} × ${escapeHtml(i.name)}${i.offerText ? `<br><span style="color:#6b3fc0;font-size:13px">${escapeHtml(i.offerText)}</span>` : ''}`, i.priceInr === null ? '' : formatRupees(i.priceInr * i.quantity)))
    .join('')}${total === null ? '' : row('Total', formatRupees(total), true)}</table>`;
}

const orderInclude = {
  items: { orderBy: { position: 'asc' as const } },
  shop: true,
  call: { include: { emailCheck: true, answeredBy: { select: { name: true } } } },
} satisfies Prisma.RequestInclude;

/**
 * Decides who is told about what. Every message is saved first and sent afterwards,
 * so a call never waits for Telegram or email, and a service that is down loses nothing.
 */
export class Alerts {
  constructor(
    private readonly live: Live,
    private readonly outside: Outside,
    private readonly jobs: Jobs
  ) {}

  private emails = (shop: { alertEmails: string }) => shop.alertEmails.split(',').map((e) => e.trim()).filter(Boolean);

  /** The Telegram text never holds a customer's name, number or words. */
  private async tellShop(
    shop: { id: string; name: string; telegramChatId: string | null; alertEmails: string },
    alert: { key: string; telegram: string; subject: string; html: string; path: string; sendAt?: Date; to?: 'telegram' | 'email' }
  ): Promise<void> {
    const rows: Prisma.NoticeCreateManyInput[] = [];
    const common = { shopId: shop.id, sendAt: alert.sendAt ?? new Date() };
    if (this.outside.telegramOn && shop.telegramChatId && alert.to !== 'email') {
      rows.push({ ...common, key: `${alert.key}:telegram`, channel: 'telegram', sendTo: shop.telegramChatId, body: `${alert.telegram}\n${link(alert.path)}` });
    }
    if (this.outside.emailOn && alert.to !== 'telegram') {
      const html = emailPage(escapeHtml(alert.subject), `${alert.html}${button(link(alert.path), 'Open Dhwani')}`, `You get this because your address is in the alert settings of ${escapeHtml(shop.name)} in Dhwani.`);
      for (const to of this.emails(shop)) rows.push({ ...common, key: `${alert.key}:${to}`, channel: 'email', sendTo: to, subject: alert.subject, body: html });
    }
    if (rows.length === 0) return;
    await withDbRetry(() => prisma.notice.createMany({ data: rows, skipDuplicates: true }));
    this.jobs.soon();
  }

  /** Runs when any call ends. Also safe to run again, because the same alert is never saved twice. */
  async callEnded(callId: string): Promise<void> {
    const call = await withDbRetry(() =>
      prisma.call.findUnique({ where: { id: callId }, include: { shop: true, requests: { select: { id: true, type: true } }, tickets: { select: { id: true } }, answeredBy: { select: { name: true } } } })
    );
    if (!call) return;
    if (call.requests.some((r) => r.type === 'ORDER')) await this.orderReady(callId);
    if (call.requests.length + call.tickets.length > 0) return; // Each of them has its own alert.
    const path = `/app/calls/${call.id}`;
    const from = call.productName ? ` from the page of ${call.productName}` : '';
    if (call.status === 'MISSED') {
      const accident = call.endReason === 'customer_hangup' && call.endedAt && call.endedAt.getTime() - call.createdAt.getTime() < ACCIDENT_MS;
      if (accident) return;
      await this.tellShop(call.shop, {
        key: `missed:${call.id}`, path, sendAt: new Date(Date.now() + MISSED_WAIT_MS),
        telegram: `Missed call at ${call.shop.name}${from}. The caller left no message.`,
        subject: 'Missed website call', html: `<p style="margin:0">A customer called ${escapeHtml(call.shop.name)}${escapeHtml(from)}, but nobody answered. They left no message.</p>`,
      });
    } else if (call.shop.alertAllCalls) {
      const who = call.answeredBy?.name ?? 'the AI';
      await this.tellShop(call.shop, {
        key: `call:${call.id}`, path,
        telegram: `Call answered by ${who} at ${call.shop.name}${from}.`,
        subject: `Call answered by ${who}`, html: `<p style="margin:0">A website call${escapeHtml(from)} was answered by ${escapeHtml(who)}.</p>`,
      });
    }
  }

  /** An order was saved. During a call it may still change, so the normal alert waits for the end. A bulk order does not wait. */
  async orderSaved(callId: string): Promise<void> {
    const order = await this.order({ callId_clientId: { callId, clientId: 'order' } });
    if (!order) return;
    if (order.call.endedAt) await this.orderReady(callId);
    else if (order.bulk) await this.shopOrder(order, true);
  }

  private order(where: Prisma.RequestWhereUniqueInput) {
    return withDbRetry(() => prisma.request.findUnique({ where, include: orderInclude }));
  }

  private async shopOrder(order: NonNullable<Awaited<ReturnType<Alerts['order']>>>, bulk: boolean): Promise<void> {
    const count = order.items.reduce((sum, i) => sum + i.quantity, 0);
    const title = `${bulk ? 'Bulk order' : 'New order'} ${order.orderNo}`;
    const by = order.call.answeredBy?.name ?? 'the AI';
    const next = order.stage === 'CONFIRMED' ? 'The customer already said yes.' : 'Please call the customer to confirm it.';
    await this.tellShop(order.shop, {
      key: `${bulk ? 'bulk' : 'order'}:${order.id}`, path: '/app/requests',
      telegram: `${title} at ${order.shop.name}\n${formatRupees(order.totalInr ?? 0)}, ${count} ${count === 1 ? 'piece' : 'pieces'}. Taken by ${by}.\n${next}`,
      subject: `${title}, ${formatRupees(order.totalInr ?? 0)}`,
      html: `<p style="margin:0">Order ${order.orderNo} from ${escapeHtml(order.name)}, taken by ${escapeHtml(by)}. ${next} The phone number is in Dhwani.</p>${itemsTable(order.items, order.totalInr)}`,
    });
  }

  private async orderReady(callId: string): Promise<void> {
    const order = await this.order({ callId_clientId: { callId, clientId: 'order' } });
    if (!order) return;
    await this.shopOrder(order, order.bulk);
    await this.tellCustomer(order.id);
  }

  /** The customer's own email about their order. Sent only to an address they proved with the code. */
  async tellCustomer(orderId: string): Promise<void> {
    if (!this.outside.emailOn) return;
    const order = await this.order({ id: orderId });
    const check = order?.call.emailCheck;
    if (!order?.orderNo || !check?.verifiedAt || !order.call.endedAt) return;
    const kind = ({ NEW: 'received', CALLED: 'received', CONFIRMED: 'confirmed', CANCELLED: 'cancelled', DELIVERED: null } as const)[order.stage ?? 'NEW'];
    if (!kind) return;
    const content = crypto.createHash('sha256').update(JSON.stringify([check.email, order.name, order.totalInr, order.items.map((i) => [i.name, i.quantity, i.priceInr])])).digest('hex').slice(0, 12);
    const state = `${kind}:${content}`;
    const sent = await prisma.notice.findMany({ where: { orderId, key: { startsWith: `customer:${orderId}:` } }, orderBy: { createdAt: 'desc' }, select: { key: true } });
    if (sent[0]?.key.endsWith(state)) return; // They already know exactly this.
    if (kind === 'cancelled' && sent.length === 0) return; // They never heard of it by email.
    const more = kind === 'cancelled' ? [] : await moreProducts(order.shopId, order.items.map((i) => i.name));
    const shop = escapeHtml(order.shop.name);
    const subject = { received: `We received your order ${order.orderNo}`, confirmed: `Your order ${order.orderNo} is confirmed`, cancelled: `Your order ${order.orderNo} is cancelled` }[kind];
    const text = {
      received: `${shop} received your order. This is not a confirmation yet. The shop will call you to confirm it.`,
      confirmed: `${shop} confirmed your order.`,
      cancelled: `Your order at ${shop} is cancelled. If this is a mistake, please call the shop.`,
    }[kind];
    await prisma.notice.createMany({
      skipDuplicates: true,
      data: [{
        shopId: order.shopId, key: `customer:${orderId}:${sent.length}:${state}`, channel: 'email', sendTo: check.email, subject: `${subject} - ${order.shop.name}`, orderId,
        body: emailPage(subject, `<p style="margin:0">Hello ${escapeHtml(order.name)},</p><p style="margin:12px 0 0">${text}</p>${itemsTable(order.items, order.totalInr)}<p style="margin:16px 0 0;color:#526077;font-size:14px">Call ID ${callCode(order.callId)}. ${kind === 'cancelled' ? '' : 'The attached PDF has the same details. '}This is not a bill. Please do not pay anyone because of this email.</p>${moreTable(order.shop, more)}`,
          `Questions? Call ${shop} on ${escapeHtml(order.shop.phone)} and say your order number. You get this email because you confirmed this address during your call.`),
      }],
    });
    this.jobs.soon();
  }

  /** A message or the call-back form. */
  async messageSaved(requestId: string): Promise<void> {
    const request = await withDbRetry(() => prisma.request.findUnique({ where: { id: requestId }, include: { shop: true } }));
    if (!request) return;
    await prisma.notice.deleteMany({ where: { key: { startsWith: `missed:${request.callId}:` }, status: 'WAITING' } });
    await this.tellShop(request.shop, {
      key: `message:${request.id}`, path: '/app/requests',
      telegram: `New message at ${request.shop.name}. The customer is waiting for a call back.`,
      subject: 'New message from a customer', html: `<p style="margin:0">${escapeHtml(request.name)} left a message and is waiting for a call back. The phone number is in Dhwani.</p><p style="margin:14px 0 0;padding:12px 16px;background:#f8fafc;border-left:3px solid #2563eb">${escapeHtml(request.message ?? '')}</p>`,
    });
  }

  async ticketSaved(ticketId: string): Promise<void> {
    const ticket = await withDbRetry(() => prisma.ticket.findUnique({ where: { id: ticketId }, include: { shop: true } }));
    if (!ticket) return;
    if (ticket.callId) await prisma.notice.deleteMany({ where: { key: { startsWith: `missed:${ticket.callId}:` }, status: 'WAITING' } });
    await this.tellShop(ticket.shop, {
      key: `ticket:${ticket.id}`, path: '/app/tickets',
      telegram: `New ticket ${ticket.number} at ${ticket.shop.name}. A customer needs help.`,
      subject: `New ticket ${ticket.number}`, html: `<p style="margin:0">${escapeHtml(ticket.name)} needs help. The phone number is in Dhwani.</p><p style="margin:14px 0 0;padding:12px 16px;background:#f8fafc;border-left:3px solid #8757d9">${escapeHtml(ticket.problem)}</p>`,
    });
  }

  async remind(shop: Parameters<Alerts['tellShop']>[0], key: string, text: string, path: string, step: number): Promise<void> {
    // First the staff group, later the owner too.
    await this.tellShop(shop, { key: `remind:${key}:${step}`, path, telegram: `${step > 1 ? 'Still waiting' : 'Reminder'} at ${shop.name}: ${text}`, subject: `${step > 1 ? 'Still waiting' : 'Reminder'}: ${text}`, html: `<p style="margin:0">${escapeHtml(text)}</p>`, ...(step === 1 && shop.telegramChatId && this.outside.telegramOn ? { to: 'telegram' as const } : {}) });
  }

  /** Sends everything that is due, and says when to look again. */
  readonly sendDue = async (now: Date): Promise<Date | null> => {
    const due = await withDbRetry(() => prisma.notice.findMany({ where: { status: 'WAITING', sendAt: { lte: now } }, orderBy: { sendAt: 'asc' }, take: 25, include: { shop: { select: { name: true } } } }));
    for (const notice of due) {
      const wait = WAITS_MIN[notice.tries]; // Undefined after the last try
      // Taking it first means two servers, or a restart, cannot send it twice at the same moment.
      const taken = await prisma.notice.updateMany({
        where: { id: notice.id, status: 'WAITING', tries: notice.tries },
        data: { tries: { increment: 1 }, sendAt: new Date(now.getTime() + (wait ?? 60) * 60_000) },
      });
      if (taken.count === 0) continue;
      try {
        if (notice.channel === 'telegram') await this.outside.sendTelegram(notice.sendTo, notice.body);
        else {
          const attachment = notice.orderId ? await this.pdfOf(notice.orderId) : undefined;
          await this.outside.sendEmail({ to: notice.sendTo, fromName: notice.shop.name, subject: notice.subject, html: notice.body, ...(attachment ? { attachment } : {}) });
        }
        await prisma.notice.update({ where: { id: notice.id }, data: { status: 'SENT', sentAt: new Date(), body: '', problem: null } });
      } catch (err) {
        const problem = (err as Error).message.slice(0, 300);
        const over = err instanceof PermanentProblem || wait === undefined;
        await prisma.notice.update({ where: { id: notice.id }, data: { problem, ...(over ? { status: 'FAILED' } : {}) } });
        console.error(`[alert] ${notice.channel} not sent (${over ? 'stopped' : 'will try again'}): ${problem}`);
      }
      if (notice.orderId) this.live.shopChanged(notice.shopId, 'requests');
    }
    const next = await prisma.notice.findFirst({ where: { status: 'WAITING' }, orderBy: { sendAt: 'asc' }, select: { sendAt: true } });
    return next?.sendAt ?? null;
  };

  private async pdfOf(orderId: string) {
    const order = await this.order({ id: orderId });
    if (!order?.orderNo || order.stage === 'CANCELLED') return undefined;
    const more = await moreProducts(order.shopId, order.items.map((i) => i.name));
    const photos = new Map((await prisma.productPhoto.findMany({ where: { id: { in: more.flatMap((m) => m.photo ?? []) } }, select: { id: true, small: true } })).map((p) => [p.id, p.small]));
    return makeOrderPdf({ ...order, orderNo: order.orderNo, more: more.map((m) => ({ ...m, photo: (m.photo && photos.get(m.photo)) || null })) });
  }

  /** After a restart: alerts that could not be saved before the server stopped. */
  async catchUp(): Promise<void> {
    const ended = await prisma.call.findMany({ where: { endedAt: { gt: new Date(Date.now() - 3_600_000) } }, select: { id: true } });
    for (const { id } of ended) await this.callEnded(id);
  }
}
