import crypto from 'node:crypto';
import type { EmailCheck } from '@prisma/client';
import type { Alerts } from './alerts.js';
import { emailPage } from './alerts.js';
import { safeEqual } from './auth.js';
import { config, webAddress } from './config.js';
import { prisma, withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { escapeHtml } from './format.js';
import type { Live } from './live.js';
import type { Outside } from './outside.js';

const CODE_MS = 10 * 60_000;
const LINK_MS = 24 * 3_600_000;
const WAIT_MS = 45_000;
const MAX_SENDS = 4;
const MAX_TRIES = 5;
const MAX_PER_ADDRESS = 6;
const DAY_MS = 24 * 3_600_000;

const scramble = (what: string) => crypto.createHmac('sha256', config.SESSION_SECRET).update(what).digest('base64url');
const codeHash = (checkId: string, email: string, code: string) => scramble(`email-code:${checkId}:${email}:${code}`);
const linkKey = (check: Pick<EmailCheck, 'id' | 'codeHash'>) => scramble(`email-link:${check.id}:${check.codeHash}`);

/**
 * Proves that an email address belongs to the customer: they type a code that only its owner can read.
 * The code is typed on the screen and never said aloud. The email itself holds nothing about the order.
 */
export class EmailChecks {
  constructor(
    private readonly live: Live,
    private readonly outside: Outside,
    private readonly alerts: Alerts
  ) {}

  view(check: EmailCheck | null) {
    return { email: check?.email ?? null, verified: Boolean(check?.verifiedAt), sent: Boolean(check?.codeHash) && !check?.verifiedAt };
  }

  async show(callId: string, extra: { ask?: boolean; suggested?: string } = {}): Promise<void> {
    const check = await withDbRetry(() => prisma.emailCheck.findUnique({ where: { callId } }));
    this.live.toCustomer(callId, 'call:email', { callId, ...this.view(check), ...extra });
  }

  async send(call: { id: string; shopId: string }, email: string) {
    if (!this.outside.emailOn) throw new AppError(503, 'Email is not set up for this shop yet.');
    const now = new Date();
    const shop = await withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id: call.shopId }, select: { name: true } }));
    const check = await withDbRetry(async () => {
      await prisma.emailCheck.createMany({ data: [{ callId: call.id, shopId: call.shopId, email }], skipDuplicates: true });
      return prisma.emailCheck.findUniqueOrThrow({ where: { callId: call.id } });
    });
    if (check.verifiedAt && check.email === email) return this.view(check);
    if (check.sends >= MAX_SENDS) throw new AppError(429, 'We already sent several codes for this call. Please use the last one, or go on without email.');
    if (check.lastSentAt && now.getTime() - check.lastSentAt.getTime() < WAIT_MS) {
      throw new AppError(429, `Please wait ${Math.ceil((WAIT_MS - now.getTime() + check.lastSentAt.getTime()) / 1000)} seconds before you ask for a new code.`);
    }
    // Nobody can use us to fill a stranger's mailbox, or to use up the day's emails.
    const since = { gt: new Date(now.getTime() - DAY_MS) };
    const [sameAddress, all] = await Promise.all([
      prisma.emailCheck.aggregate({ _sum: { sends: true }, where: { email, lastSentAt: since } }),
      prisma.emailCheck.aggregate({ _sum: { sends: true }, where: { lastSentAt: since } }),
    ]);
    if ((sameAddress._sum.sends ?? 0) >= MAX_PER_ADDRESS || (all._sum.sends ?? 0) >= config.MAX_DAILY_EMAIL_CODES) {
      throw new AppError(429, 'We cannot send more codes to this address today. Your order is safe without email.');
    }
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    const next = { email, codeHash: codeHash(check.id, email, code), expiresAt: new Date(now.getTime() + CODE_MS), tries: 0, lastSentAt: now, verifiedAt: null };
    const saved = await prisma.emailCheck.updateMany({ where: { id: check.id, sends: check.sends }, data: { ...next, sends: { increment: 1 } } });
    if (saved.count === 0) throw new AppError(429, 'A code is already on its way.');
    const name = escapeHtml(shop.name);
    const url = `${webAddress}/confirm-email#${check.id}.${linkKey({ id: check.id, codeHash: next.codeHash })}`;
    try {
      await this.outside.sendEmail({
        to: email, fromName: shop.name, subject: `${code} is your code for ${shop.name}`,
        html: emailPage(name, `<p style="margin:0">Type this code on the call page to get your order details by email:</p><p style="margin:18px 0;font-size:34px;font-weight:bold;letter-spacing:8px">${code}</p><p style="margin:0">It works for 10 minutes. Is the call page already closed? <a href="${url}">Confirm this email address here</a>.</p>`,
          `Nobody from ${name} will ask you to say this code aloud. If you did not call ${name}, you can ignore this email.`),
      });
    } catch (err) {
      console.error('[email code]', (err as Error).message);
      await prisma.emailCheck.update({ where: { id: check.id }, data: { codeHash: null } });
      throw new AppError(502, 'We could not send the code. Please check the address, or go on without email.');
    }
    await this.show(call.id);
    this.live.shopChanged(call.shopId, 'requests');
    return { email, verified: false, sent: true };
  }

  async verify(call: { id: string; shopId: string }, code: string) {
    // Counting first means that many guesses at the same moment are all counted.
    const counted = await prisma.emailCheck.updateMany({
      where: { callId: call.id, verifiedAt: null, codeHash: { not: null }, expiresAt: { gt: new Date() }, tries: { lt: MAX_TRIES } },
      data: { tries: { increment: 1 } },
    });
    const check = await prisma.emailCheck.findUnique({ where: { callId: call.id } });
    if (check?.verifiedAt) return this.view(check);
    if (counted.count === 0 || !check?.codeHash) throw new AppError(400, 'This code no longer works. Please ask for a new one.');
    if (!safeEqual(codeHash(check.id, check.email, code), check.codeHash)) {
      const left = MAX_TRIES - check.tries;
      throw new AppError(400, left > 0 ? `This code is not right. You can try ${left} more ${left === 1 ? 'time' : 'times'}.` : 'This code is not right. Please ask for a new one.');
    }
    return this.finish(check);
  }

  /** The link in the same email, for a customer who already closed the call page. */
  async verifyLink(token: string) {
    const [id, key, extra] = token.split('.');
    const check = id && key && extra === undefined ? await withDbRetry(() => prisma.emailCheck.findUnique({ where: { id }, include: { shop: { select: { name: true } } } })) : null;
    if (!check?.codeHash || !safeEqual(key!, linkKey(check)) || !check.lastSentAt || Date.now() - check.lastSentAt.getTime() > LINK_MS) {
      throw new AppError(400, 'This link no longer works. Your order is still safe with the shop.');
    }
    if (!check.verifiedAt) await this.finish(check);
    return { shopName: check.shop.name };
  }

  private async finish(check: EmailCheck) {
    const done = await prisma.emailCheck.update({ where: { id: check.id }, data: { verifiedAt: new Date() } });
    await this.show(check.callId);
    this.live.shopChanged(check.shopId, 'requests');
    const order = await prisma.request.findUnique({ where: { callId_clientId: { callId: check.callId, clientId: 'order' } }, select: { id: true } });
    if (order) await this.alerts.tellCustomer(order.id);
    return this.view(done);
  }
}
