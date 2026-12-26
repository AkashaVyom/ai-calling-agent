import crypto from 'node:crypto';
import type { Call, Prisma, PrismaClient } from '@prisma/client';
import { agentCallKey, customerCallKey } from './auth.js';
import { withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { startOfDay } from './hours.js';
import type { Live } from './live.js';
import type { Media } from './livekit.js';
import type { CurrentUser } from './middleware.js';

/*
 * One call moves in one direction only:
 *
 *   RINGING ──► ANSWERED (a staff member) ──────────► ENDED
 *      │
 *      └──────► AI_ACTIVE, handledByAi=false (AI is on its way) ──► MISSED
 *                     └──► AI_ACTIVE, handledByAi=true (AI is talking) ──► ENDED
 *
 * Every step is one conditional database update ("change it only if it is still RINGING"),
 * so two people, a timer and the AI can never all win. Deadlines are stored in the database;
 * the timers below only wake us up on time and are set again after a restart.
 */

export type EndReason =
  | 'customer_hangup' | 'customer_left' | 'customer_wants_message'
  | 'staff_hangup' | 'staff_left'
  | 'ai_finished' | 'ai_failed' | 'ai_unavailable' | 'ai_off'
  | 'time_limit' | 'service_unavailable' | 'server_restarted';
export type AiReason = 'no_answer' | 'declined' | 'busy' | 'offline';

/** After these, the customer did not get what they needed, so offer the message form. */
const OFFER_FORM = new Set<string>([
  'customer_wants_message', 'staff_left', 'ai_failed', 'ai_unavailable', 'ai_off', 'service_unavailable', 'server_restarted',
]);

export interface CallView {
  callId: string;
  phase: 'ringing' | 'ai-joining' | 'ai' | 'staff' | 'ended';
  /** Only ever goes up. The page ignores anything lower than what it already shows. */
  step: number;
  reason: string | null;
  offerForm: boolean;
  /** The customer is told while it happens, too. */
  recorded: boolean;
  answeredAt: string | null;
  endsAt: string | null;
  /** The page compares this with its own clock, so a wrong phone clock does not matter. */
  now: string;
}

const OPEN = ['RINGING', 'ANSWERED', 'AI_ACTIVE'] as const;
export const isOpen = (call: Pick<Call, 'status'>): boolean => (OPEN as readonly string[]).includes(call.status);

export function viewOf(
  call: Pick<Call, 'id' | 'status' | 'handledByAi' | 'endReason' | 'answeredAt' | 'maxEndsAt' | 'recordingAllowed'>
): CallView {
  const phase =
    call.status === 'RINGING' ? 'ringing'
    : call.status === 'ANSWERED' ? 'staff'
    : call.status === 'AI_ACTIVE' ? (call.handledByAi ? 'ai' : 'ai-joining')
    : 'ended';
  return {
    callId: call.id,
    phase,
    step: { ringing: 1, 'ai-joining': 2, ai: 3, staff: 3, ended: 4 }[phase],
    reason: phase === 'ended' ? call.endReason : null,
    offerForm: phase === 'ended' && OFFER_FORM.has(call.endReason ?? ''),
    recorded: phase === 'staff' && call.recordingAllowed,
    answeredAt: call.answeredAt?.toISOString() ?? null,
    endsAt: call.maxEndsAt?.toISOString() ?? null,
    now: new Date().toISOString(),
  };
}

export const customerIdentity = (callId: string) => `customer-${callId}`;
export const staffIdentity = (userId: string) => `staff-${userId}`;

export interface EngineTimings {
  aiJoinMs: number;
  maxDurationSec: number;
  /** How long a dropped page has to come back. */
  graceMs: number;
  /** How often we check who is really in the room. */
  monitorMs: number;
  /** Smallest wait after a restart, so pages can reconnect first. */
  recoverMs: number;
}

export class CallEngine {
  private timers = new Map<string, NodeJS.Timeout>();
  private misses = new Map<string, number>();

  constructor(
    private readonly db: PrismaClient,
    private readonly live: Live,
    private readonly media: Media,
    private readonly timings: EngineTimings,
    private readonly platformDailyLimit: number
  ) {}

  // ---------- timers ----------

  private arm(callId: string, kind: 'ring' | 'ai' | 'max' | 'monitor', ms: number, run: () => Promise<unknown>): void {
    const key = `${callId}:${kind}`;
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      run().catch((err: Error) => console.error(`[call ${callId}] ${kind} timer:`, err.message));
    }, Math.max(0, ms));
    timer.unref();
    this.timers.set(key, timer);
  }

  private disarm(callId: string, kinds: Array<'ring' | 'ai' | 'max' | 'monitor'>): void {
    for (const kind of kinds) {
      clearTimeout(this.timers.get(`${callId}:${kind}`));
      this.timers.delete(`${callId}:${kind}`);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  // ---------- reading ----------

  private find(callId: string) {
    return withDbRetry(() => this.db.call.findUnique({ where: { id: callId } }));
  }

  /** The complete picture for one staff member. Sent after every change, so nothing can be missed. */
  async staffState(userId: string) {
    const sequence = this.live.nextSequence();
    const user = await withDbRetry(() =>
      this.db.user.findUnique({ where: { id: userId }, select: { isOnline: true, isActive: true, shopId: true } })
    );
    if (!user?.shopId || !user.isActive) return { sequence, now: new Date().toISOString(), isOnline: false, activeCall: null, ringing: [] };
    const calls = await withDbRetry(() =>
      this.db.call.findMany({
        where: {
          shopId: user.shopId!,
          OR: [
            { status: 'ANSWERED', answeredById: userId },
            {
              status: 'RINGING',
              targetStaffIds: { has: userId },
              NOT: { declinedStaffIds: { has: userId } },
              ringEndsAt: { gt: new Date() },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
      })
    );
    const active = calls.find((c) => c.status === 'ANSWERED');
    return {
      sequence,
      now: new Date().toISOString(),
      isOnline: user.isOnline,
      activeCall: active
        ? { id: active.id, customerName: active.customerName, answeredAt: active.answeredAt, endsAt: active.maxEndsAt }
        : null,
      ringing:
        active || !user.isOnline
          ? []
          : calls.map((c) => ({ id: c.id, customerName: c.customerName, ringEndsAt: c.ringEndsAt })),
    };
  }

  private async pushStaff(userIds: Iterable<string>): Promise<void> {
    await Promise.all(
      [...new Set(userIds)].map(async (id) => {
        if (this.live.isStaffConnected(id)) this.live.toUser(id, 'staff:state', await this.staffState(id));
      })
    );
  }

  /** Tells everyone who can see this call that it changed. */
  private async announce(callId: string): Promise<Call | null> {
    const call = await this.find(callId);
    if (!call) return null;
    this.live.toCustomer(callId, 'call:state', viewOf(call));
    this.live.shopChanged(call.shopId, 'calls');
    await this.pushStaff([...call.targetStaffIds, ...(call.answeredById ? [call.answeredById] : [])]);
    return call;
  }

  // ---------- starting ----------

  /** Online, page open, and not already talking to a customer. */
  private async whoCanAnswer(shopId: string, only?: string[]) {
    const online = await withDbRetry(() =>
      this.db.user.findMany({
        where: { shopId, isActive: true, isOnline: true, ...(only ? { id: { in: only } } : {}) },
        select: { id: true, answeredCalls: { where: { status: 'ANSWERED' }, select: { id: true }, take: 1 } },
      })
    );
    const connected = online.filter((u) => this.live.isStaffConnected(u.id));
    return { free: connected.filter((u) => u.answeredCalls.length === 0).map((u) => u.id), connected: connected.length };
  }

  async start(params: { slug: string; customerName?: string; sawRecordingNotice?: boolean }) {
    const shop = await withDbRetry(() => this.db.shop.findUnique({ where: { slug: params.slug } }));
    if (!shop) throw new AppError(404, 'We could not find this shop.');
    if (shop.status !== 'ACTIVE') throw new AppError(403, 'Calls to this shop are paused right now.');

    const since = startOfDay(shop.timezone);
    const [shopCalls, allCalls] = await withDbRetry(() =>
      Promise.all([
        this.db.call.count({ where: { shopId: shop.id, createdAt: { gte: since } } }),
        this.db.call.count({ where: { createdAt: { gte: since } } }),
      ])
    );
    if (shopCalls >= shop.maxDailyCalls || allCalls >= this.platformDailyLimit) {
      throw new AppError(429, 'This shop cannot take more website calls today. Please try again tomorrow.');
    }

    const { free, connected } = await this.whoCanAnswer(shop.id);
    const now = Date.now();
    const call = await withDbRetry(() =>
      this.db.call.create({
        data: {
          shopId: shop.id,
          roomName: `${shop.slug}-${crypto.randomBytes(9).toString('hex')}`,
          customerName: params.customerName || 'Website customer',
          targetStaffIds: free,
          ringEndsAt: new Date(now + (free.length > 0 ? shop.ringSeconds * 1000 : 0)),
          maxDurationSec: this.timings.maxDurationSec,
          recordingAllowed: shop.recordCalls && params.sawRecordingNotice === true,
        },
      })
    );

    let access: { token: string; serverUrl: string };
    try {
      await this.media.createRoom(call.roomName);
      access = await this.media.createToken({
        roomName: call.roomName,
        identity: customerIdentity(call.id),
        name: call.customerName ?? 'Customer',
      });
    } catch (err) {
      console.error('[livekit] could not open a call room:', (err as Error).message);
      await this.finish(call.id, 'service_unavailable');
      const failed = (await this.find(call.id))!;
      return { callId: call.id, key: customerCallKey(call.id), state: viewOf(failed), token: null, serverUrl: null };
    }

    this.watch(call.id);
    if (free.length > 0) {
      this.arm(call.id, 'ring', shop.ringSeconds * 1000, () => this.sendToAi(call.id, 'no_answer'));
      await this.announce(call.id);
    } else {
      await this.sendToAi(call.id, connected > 0 ? 'busy' : 'offline');
    }
    const current = (await this.find(call.id))!;
    return { callId: call.id, key: customerCallKey(call.id), state: viewOf(current), ...access };
  }

  // ---------- staff ----------

  async accept(user: CurrentUser, callId: string) {
    const answeredAt = new Date();
    const result = await withDbRetry(() =>
      this.db.$transaction(async (tx) => {
        // Lock this person first, so two Accept taps on two calls cannot both work.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
        const already = await tx.call.findFirst({ where: { answeredById: user.id, status: 'ANSWERED' }, select: { id: true } });
        if (already) return already.id === callId ? 'won' : 'busy';
        const claimed = await tx.call.updateMany({
          where: { id: callId, shopId: user.shopId!, status: 'RINGING', targetStaffIds: { has: user.id } },
          data: {
            status: 'ANSWERED',
            answeredById: user.id,
            answeredAt,
            maxEndsAt: new Date(answeredAt.getTime() + this.timings.maxDurationSec * 1000),
          },
        });
        return claimed.count === 1 ? 'won' : 'late';
      })
    );
    if (result === 'busy') throw new AppError(409, 'You are already on a call.');
    if (result === 'late') {
      const call = await withDbRetry(() =>
        this.db.call.findFirst({ where: { id: callId, shopId: user.shopId! }, include: { answeredBy: { select: { name: true } } } })
      );
      if (!call) throw new AppError(404, 'We could not find this call.');
      throw new AppError(409, call.answeredBy ? `${call.answeredBy.name} already answered this call.` : 'This call is no longer ringing.');
    }

    this.disarm(callId, ['ring', 'ai']);
    this.arm(callId, 'max', this.timings.maxDurationSec * 1000, () => this.finish(callId, 'time_limit'));
    this.watch(callId);
    await this.announce(callId);
    await this.reviewRinging(user.shopId!); // This person is busy now. Other calls may have nobody left.
    return this.staffAccess(user, callId);
  }

  /** Also used to come back after a refresh or a lost connection. */
  async staffAccess(user: CurrentUser, callId: string) {
    const call = await withDbRetry(() =>
      this.db.call.findFirst({ where: { id: callId, shopId: user.shopId!, status: 'ANSWERED', answeredById: user.id } })
    );
    if (!call) throw new AppError(409, 'This call has ended.');
    const access = await this.media.createToken({ roomName: call.roomName, identity: staffIdentity(user.id), name: user.name });
    return { callId, customerName: call.customerName, answeredAt: call.answeredAt, endsAt: call.maxEndsAt, record: call.recordingAllowed, ...access };
  }

  async decline(user: CurrentUser, callId: string): Promise<void> {
    const updated = await withDbRetry(() =>
      this.db.call.updateMany({
        where: {
          id: callId, shopId: user.shopId!, status: 'RINGING',
          targetStaffIds: { has: user.id }, NOT: { declinedStaffIds: { has: user.id } },
        },
        data: { declinedStaffIds: { push: user.id } },
      })
    );
    if (updated.count === 0) return;
    await this.pushStaff([user.id]);
    await this.reviewRinging(user.shopId!);
  }

  async setOnline(userId: string, shopId: string, online: boolean): Promise<void> {
    await withDbRetry(() => this.db.user.update({ where: { id: userId }, data: { isOnline: online } }));
    await this.pushStaff([userId]);
    this.live.shopChanged(shopId, 'team');
    if (!online) await this.reviewRinging(shopId);
  }

  /** If nobody is left who could answer a ringing call, send it to AI now instead of waiting. */
  async reviewRinging(shopId: string): Promise<void> {
    const ringing = await withDbRetry(() => this.db.call.findMany({ where: { shopId, status: 'RINGING' } }));
    for (const call of ringing) {
      const waitingFor = call.targetStaffIds.filter((id) => !call.declinedStaffIds.includes(id));
      const { free, connected } = await this.whoCanAnswer(shopId, waitingFor);
      if (free.length > 0) continue;
      await this.sendToAi(call.id, connected > 0 ? 'busy' : waitingFor.length === 0 ? 'declined' : 'offline');
    }
  }

  // ---------- AI ----------

  private async sendToAi(callId: string, why: AiReason): Promise<void> {
    const now = Date.now();
    const moved = await withDbRetry(() =>
      this.db.call.updateMany({
        where: { id: callId, status: 'RINGING' },
        data: { status: 'AI_ACTIVE', aiReason: why, aiDeadlineAt: new Date(now + this.timings.aiJoinMs) },
      })
    );
    if (moved.count === 0) return; // Someone answered or the customer left first.
    this.disarm(callId, ['ring']);

    const call = await withDbRetry(() => this.db.call.findUnique({ where: { id: callId }, include: { shop: true } }));
    if (!call) return;
    if (!call.shop.aiEnabled) {
      await this.finish(callId, 'ai_off');
      return;
    }
    this.arm(callId, 'ai', this.timings.aiJoinMs, () => this.aiFailed(callId));
    await this.announce(callId);
    try {
      await this.media.sendAgent(call.roomName, { callId, callKey: agentCallKey(callId) });
    } catch (err) {
      console.error('[livekit] could not send the AI:', (err as Error).message);
      await this.aiFailed(callId);
    }
  }

  /** The AI says this only when it can really talk, not when it has just entered the room. */
  async aiReady(callId: string): Promise<boolean> {
    const answeredAt = new Date();
    const updated = await withDbRetry(() =>
      this.db.call.updateMany({
        where: { id: callId, status: 'AI_ACTIVE', handledByAi: false },
        data: {
          handledByAi: true,
          answeredAt,
          maxEndsAt: new Date(answeredAt.getTime() + this.timings.maxDurationSec * 1000),
        },
      })
    );
    if (updated.count === 0) {
      const call = await this.find(callId);
      return call?.status === 'AI_ACTIVE' && call.handledByAi;
    }
    this.disarm(callId, ['ai']);
    this.arm(callId, 'max', this.timings.maxDurationSec * 1000, () => this.finish(callId, 'time_limit'));
    this.watch(callId);
    await this.announce(callId);
    return true;
  }

  /** A finished call is never touched here, so a late AI error cannot hide a good call. */
  async aiFailed(callId: string): Promise<void> {
    const call = await this.find(callId);
    if (call?.status !== 'AI_ACTIVE') return;
    await this.finish(callId, call.handledByAi ? 'ai_failed' : 'ai_unavailable');
  }

  // ---------- ending ----------

  async finish(callId: string, reason: EndReason): Promise<void> {
    const end = (where: Prisma.CallWhereInput, status: 'ENDED' | 'MISSED') =>
      withDbRetry(() =>
        this.db.call.updateMany({ where: { id: callId, ...where }, data: { status, endReason: reason, endedAt: new Date() } })
      );
    const spokeTo: Prisma.CallWhereInput = { OR: [{ status: 'ANSWERED' }, { status: 'AI_ACTIVE', handledByAi: true }] };
    const waiting: Prisma.CallWhereInput = { OR: [{ status: 'RINGING' }, { status: 'AI_ACTIVE', handledByAi: false }] };
    // Tried twice because the call may move from waiting to answered between the two updates.
    let ended = 0;
    for (let i = 0; i < 2 && ended === 0; i += 1) {
      ended = (await end(waiting, 'MISSED')).count || (await end(spokeTo, 'ENDED')).count;
    }
    if (ended === 0) return;
    this.disarm(callId, ['ring', 'ai', 'max', 'monitor']);
    this.misses.delete(callId);
    const call = await this.announce(callId);
    if (call) await this.media.closeRoom(call.roomName);
  }

  // ---------- closed tabs, lost internet, crashed AI ----------

  private watch(callId: string, ms = this.timings.monitorMs): void {
    this.arm(callId, 'monitor', ms, () => this.monitor(callId));
  }

  customerPageClosed(callId: string): void {
    this.watch(callId, this.timings.graceMs);
  }

  async staffPageClosed(userId: string, shopId: string): Promise<void> {
    setTimeout(() => {
      if (this.live.isStaffConnected(userId)) return;
      this.live.shopChanged(shopId, 'team');
      this.reviewRinging(shopId).catch((err: Error) => console.error('[staff left]', err.message));
    }, this.timings.graceMs).unref();
    const call = await withDbRetry(() =>
      this.db.call.findFirst({ where: { answeredById: userId, status: 'ANSWERED' }, select: { id: true } })
    );
    if (call) this.watch(call.id, this.timings.graceMs);
  }

  /** Asks LiveKit who is really in the room, and ends calls that one side has left. */
  private async monitor(callId: string): Promise<void> {
    const call = await this.find(callId);
    if (!call || !isOpen(call)) return;
    const people = await this.media.listPeople(call.roomName);
    if (people) {
      const inRoom = (identity: string) => people.some((p) => p.identity === identity);
      let gone: EndReason | null = null;
      let pageOpen = false;
      if (!inRoom(customerIdentity(callId))) {
        gone = 'customer_left';
        pageOpen = this.live.isCustomerConnected(callId);
      } else if (call.status === 'ANSWERED' && !inRoom(staffIdentity(call.answeredById!))) {
        gone = 'staff_left';
        pageOpen = this.live.isStaffConnected(call.answeredById!);
      } else if (call.status === 'AI_ACTIVE' && call.handledByAi && !people.some((p) => p.isAgent)) {
        gone = 'ai_failed';
        pageOpen = true; // Give a moving AI one more check.
      }
      if (gone) {
        const misses = (this.misses.get(callId) ?? 0) + 1;
        this.misses.set(callId, misses);
        // With the page still open they may be reconnecting, so wait for a second check.
        if (!pageOpen || misses >= 2) {
          await this.finish(callId, gone);
          return;
        }
        this.watch(callId, this.timings.graceMs);
        return;
      } else {
        this.misses.delete(callId);
      }
    }
    this.watch(callId);
  }

  /** After a restart: pick up every open call from the database instead of losing it. */
  async recover(): Promise<number> {
    const open = await withDbRetry(() => this.db.call.findMany({ where: { status: { in: [...OPEN] } } }));
    const left = (at: Date | null) => Math.max(this.timings.recoverMs, (at?.getTime() ?? 0) - Date.now());
    for (const call of open) {
      if (call.status === 'RINGING') {
        this.arm(call.id, 'ring', left(call.ringEndsAt), () => this.sendToAi(call.id, 'no_answer'));
      } else if (call.status === 'AI_ACTIVE' && !call.handledByAi) {
        this.arm(call.id, 'ai', left(call.aiDeadlineAt), () => this.aiFailed(call.id));
      } else {
        this.arm(call.id, 'max', left(call.maxEndsAt), () => this.finish(call.id, 'time_limit'));
      }
      this.watch(call.id, this.timings.recoverMs);
    }
    return open.length;
  }
}
