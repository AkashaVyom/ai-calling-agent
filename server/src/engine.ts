import crypto from 'node:crypto';
import type { Call, Prisma, PrismaClient } from '@prisma/client';
import { agentCallKey, customerCallKey } from './auth.js';
import { config } from './config.js';
import { withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { startOfDay } from './hours.js';
import type { Live } from './live.js';
import type { Media } from './livekit.js';
import type { CurrentUser } from './middleware.js';
import type { Outside } from './outside.js';

/*
 * One call moves in one direction only:
 *
 *   RINGING ──► ANSWERED (a staff member) ──────────► ENDED
 *      │
 *      └──────► AI_ACTIVE, handledByAi=false (AI is on its way) ──► MISSED
 *                     └──► AI_ACTIVE, handledByAi=true (AI is talking) ──► ENDED
 *
 * Three steps go another way, and each adds 1 to "round" so that pages know which news is newer:
 *   a staff member's connection is lost: ANSWERED ──► RINGING for the others, then AI
 *   the AI stops:                         AI_ACTIVE ──► AI_ACTIVE with a new AI, once
 *   a person takes over from the AI:      AI_ACTIVE ──► ANSWERED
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
export type AiReason = 'no_answer' | 'declined' | 'busy' | 'offline' | 'staff_lost';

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
  /** The call was going on and is being joined again. */
  again: boolean;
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
  call: Pick<Call, 'id' | 'status' | 'handledByAi' | 'endReason' | 'answeredAt' | 'maxEndsAt' | 'recordingAllowed' | 'round'>
): CallView {
  const phase =
    call.status === 'RINGING' ? 'ringing'
    : call.status === 'ANSWERED' ? 'staff'
    : call.status === 'AI_ACTIVE' ? (call.handledByAi ? 'ai' : 'ai-joining')
    : 'ended';
  return {
    callId: call.id,
    phase,
    step: phase === 'ended' ? 9999 : call.round * 10 + { ringing: 1, 'ai-joining': 2, ai: 3, staff: 4 }[phase],
    reason: phase === 'ended' ? call.endReason : null,
    again: (phase === 'ringing' || phase === 'ai-joining') && call.round > 0,
    offerForm: phase === 'ended' && OFFER_FORM.has(call.endReason ?? ''),
    recorded: phase === 'staff' && call.recordingAllowed,
    answeredAt: call.answeredAt?.toISOString() ?? null,
    endsAt: call.maxEndsAt?.toISOString() ?? null,
    now: new Date().toISOString(),
  };
}

export const customerIdentity = (callId: string) => `customer-${callId}`;
export const staffIdentity = (userId: string) => `staff-${userId}`;
/** Goes with a notification, so only a phone that got it can say that it arrived. */
export const ringKey = (callId: string) => crypto.createHmac('sha256', config.SESSION_SECRET).update(`ring:${callId}`).digest('base64url');

export interface EngineTimings {
  aiJoinMs: number;
  maxDurationSec: number;
  /** How long a dropped page has to come back. */
  graceMs: number;
  /** How often we check who is really in the room. */
  monitorMs: number;
  /** Smallest wait after a restart, so pages can reconnect first. */
  recoverMs: number;
  /** How often a closed dashboard is notified while a call rings. */
  pushMs: number;
  /** How long we wait for the first sign that a notification arrived, when nobody has the dashboard open. */
  pushAnswerMs: number;
  /** How long the AI may say goodbye after a person took over. */
  aiLeaveMs: number;
}

type TimerKind = 'ring' | 'ai' | 'max' | 'monitor' | 'push' | 'leave';
const ALL_TIMERS: TimerKind[] = ['ring', 'ai', 'max', 'monitor', 'push', 'leave'];
/** After this many untouched rings in a row, the person is set to offline. */
const MAX_MISSED_RINGS = 3;

export class CallEngine {
  private timers = new Map<string, NodeJS.Timeout>();
  private misses = new Map<string, number>();
  /** Calls whose notification reached at least one phone. */
  private reached = new Set<string>();
  /** Set by the app: runs after any call ends. */
  onEnded: (callId: string) => Promise<void> = async () => {};

  constructor(
    private readonly db: PrismaClient,
    private readonly live: Live,
    private readonly media: Media,
    private readonly timings: EngineTimings,
    private readonly platformDailyLimit: number,
    private readonly outside: Outside
  ) {}

  // ---------- timers ----------

  private arm(callId: string, kind: TimerKind, ms: number, run: () => Promise<unknown>): void {
    const key = `${callId}:${kind}`;
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      run().catch((err: Error) => console.error(`[call ${callId}] ${kind} timer:`, err.message));
    }, Math.max(0, ms));
    timer.unref();
    this.timers.set(key, timer);
  }

  private disarm(callId: string, kinds: TimerKind[]): void {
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
        ? { id: active.id, customerName: active.customerName, productName: active.productName, tookOver: active.takenOverAt !== null, answeredAt: active.answeredAt, endsAt: active.maxEndsAt }
        : null,
      ringing:
        active || !user.isOnline
          ? []
          : calls.map((c) => ({ id: c.id, customerName: c.customerName, productName: c.productName, again: c.round > 0, ringEndsAt: c.ringEndsAt })),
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

  /** Online, reachable (page open, or notifications on), and not already talking to a customer. */
  private async whoCanAnswer(shopId: string, only?: string[]) {
    const online = await withDbRetry(() =>
      this.db.user.findMany({
        where: { shopId, isActive: true, isOnline: true, ...(only ? { id: { in: only } } : {}) },
        select: { id: true, devices: { select: { id: true }, take: 1 }, answeredCalls: { where: { status: 'ANSWERED' }, select: { id: true }, take: 1 } },
      })
    );
    const connected = online.filter((u) => this.live.isStaffConnected(u.id) || u.devices.length > 0);
    return { free: connected.filter((u) => u.answeredCalls.length === 0).map((u) => u.id), connected: connected.length };
  }

  async start(params: { slug: string; customerName?: string; sawRecordingNotice?: boolean; productId?: string }) {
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

    // A wrong or old product link must never stop a call, so it is only ignored.
    const product = params.productId
      ? await withDbRetry(() => this.db.product.findFirst({ where: { id: params.productId, shopId: shop.id, isActive: true }, select: { id: true, name: true } }))
      : null;
    const { free, connected } = await this.whoCanAnswer(shop.id);
    const now = Date.now();
    const call = await withDbRetry(() =>
      this.db.call.create({
        data: {
          shopId: shop.id,
          roomName: `${shop.slug}-${crypto.randomBytes(9).toString('hex')}`,
          customerName: params.customerName || 'Website customer',
          targetStaffIds: free,
          productId: product?.id ?? null,
          productName: product?.name ?? null,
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
      this.notifyClosedPages(call.id);
    } else {
      await this.sendToAi(call.id, connected > 0 ? 'busy' : 'offline');
    }
    const current = (await this.find(call.id))!;
    return { callId: call.id, key: customerCallKey(call.id), state: viewOf(current), ...access };
  }

  // ---------- people whose dashboard is closed ----------

  /** Sends a notification again and again while the call rings, to people who do not have the page open. */
  private notifyClosedPages(callId: string): void {
    const startedAt = Date.now();
    const round = async () => {
      const call = await this.find(callId);
      if (call?.status !== 'RINGING') return;
      const waitingFor = call.targetStaffIds.filter((id) => !call.declinedStaffIds.includes(id));
      const closed = waitingFor.filter((id) => !this.live.isStaffConnected(id));
      if (closed.length === 0) {
        this.arm(callId, 'push', this.timings.pushMs, round); // Someone may close the page while it rings.
        return;
      }
      // Nobody has the page open and no phone answered our notification: do not keep the customer waiting.
      if (closed.length === waitingFor.length && !this.reached.has(callId) && Date.now() - startedAt >= this.timings.pushAnswerMs) {
        await this.sendToAi(callId, call.round > 0 ? 'staff_lost' : 'offline');
        return;
      }
      this.arm(callId, 'push', this.timings.pushMs, round);
      const [devices, shop] = await withDbRetry(() =>
        Promise.all([
          this.db.device.findMany({ where: { userId: { in: closed }, user: { isOnline: true, isActive: true } } }),
          this.db.shop.findUniqueOrThrow({ where: { id: call.shopId }, select: { name: true } }),
        ])
      );
      await Promise.all(
        devices.map(async (device) => {
          try {
            const result = await this.outside.push(device, { type: 'call', callId, key: ringKey(callId), title: `Call for ${shop.name}`, body: call.productName ? `About ${call.productName}. Tap to answer.` : 'A customer is calling. Tap to answer.' });
            if (result === 'gone') await this.db.device.deleteMany({ where: { id: device.id } });
          } catch (err) {
            console.error('[notification]', (err as Error).message);
          }
        })
      );
    };
    void round().catch((err: Error) => console.error(`[call ${callId}] notification:`, err.message));
  }

  /** A phone tells us that it showed the notification. */
  ringArrived(callId: string): void {
    if (this.timers.has(`${callId}:ring`)) this.reached.add(callId);
  }

  /** People who let three calls ring without touching them are probably not there. */
  private async countMissedRings(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await this.db.user.updateMany({ where: { id: { in: userIds } }, data: { missedRings: { increment: 1 } } });
    const away = await this.db.user.findMany({ where: { id: { in: userIds }, isOnline: true, missedRings: { gte: MAX_MISSED_RINGS } }, select: { id: true, shopId: true, devices: true } });
    for (const person of away) {
      await this.setOnline(person.id, person.shopId!, false);
      this.live.toUser(person.id, 'staff:notice', { text: 'You missed 3 calls in a row, so you are offline now. Switch to Online when you are back.' });
      if (this.live.isStaffConnected(person.id)) continue;
      for (const device of person.devices) {
        await this.outside.push(device, { type: 'offline', title: 'You are offline now', body: 'You missed 3 calls in a row. Open Dhwani to go online again.' }).catch(() => {});
      }
    }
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

    await this.personAnswered(user, callId);
    return this.staffAccess(user, callId);
  }

  private async personAnswered(user: CurrentUser, callId: string): Promise<void> {
    this.disarm(callId, ['ring', 'ai', 'push']);
    this.arm(callId, 'max', this.timings.maxDurationSec * 1000, () => this.finish(callId, 'time_limit'));
    this.watch(callId);
    await this.db.user.updateMany({ where: { id: user.id }, data: { missedRings: 0 } });
    await this.announce(callId);
    await this.reviewRinging(user.shopId!); // This person is busy now. Other calls may have nobody left.
  }

  /** A person joins a call that the AI has. The AI says goodbye by itself when it sees them in the room. */
  async takeOver(user: CurrentUser, callId: string) {
    const now = new Date();
    const result = await withDbRetry(() =>
      this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
        const already = await tx.call.findFirst({ where: { answeredById: user.id, status: 'ANSWERED' }, select: { id: true } });
        if (already) return already.id === callId ? 'won' : 'busy';
        const taken = await tx.call.updateMany({
          where: { id: callId, shopId: user.shopId!, status: 'AI_ACTIVE' },
          data: { status: 'ANSWERED', answeredById: user.id, takenOverAt: now, round: { increment: 1 }, maxEndsAt: new Date(now.getTime() + this.timings.maxDurationSec * 1000) },
        });
        return taken.count === 1 ? 'won' : 'late';
      })
    );
    if (result === 'busy') throw new AppError(409, 'You are already on a call.');
    if (result === 'late') throw new AppError(409, 'This call has ended, or someone else already joined it.');
    await withDbRetry(() => this.db.call.updateMany({ where: { id: callId, answeredAt: null }, data: { answeredAt: now } }));
    await this.personAnswered(user, callId);
    this.arm(callId, 'leave', this.timings.aiLeaveMs, async () => {
      const call = await this.find(callId);
      if (call?.status === 'ANSWERED') await this.media.removeAgents(call.roomName);
    });
    return this.staffAccess(user, callId);
  }

  /** The connection to the staff member is gone. Ring the others, then the AI. The customer stays in the call. */
  private async staffDropped(callId: string): Promise<void> {
    const call = await withDbRetry(() => this.db.call.findUnique({ where: { id: callId }, include: { shop: true } }));
    if (call?.status !== 'ANSWERED' || !call.answeredById) return;
    const lost = call.answeredById;
    const gone = [...call.droppedStaffIds, lost];
    const others = (await this.whoCanAnswer(call.shopId)).free.filter((id) => !gone.includes(id));
    if (others.length === 0 && !call.shop.aiEnabled) {
      await this.finish(callId, 'staff_left');
      return;
    }
    const ringMs = others.length > 0 ? call.shop.ringSeconds * 1000 : 0;
    const moved = await withDbRetry(() =>
      this.db.call.updateMany({
        where: { id: callId, status: 'ANSWERED', answeredById: lost },
        data: {
          status: 'RINGING', answeredById: null, answeredAt: null, takenOverAt: null, droppedStaffIds: gone, targetStaffIds: others, declinedStaffIds: [],
          round: { increment: 1 }, ringEndsAt: new Date(Date.now() + ringMs),
        },
      })
    );
    if (moved.count === 0) return;
    this.disarm(callId, ['max', 'leave']);
    this.misses.delete(callId);
    this.reached.delete(callId);
    await this.media.removePerson(call.roomName, staffIdentity(lost));
    await this.pushStaff([lost]);
    if (others.length === 0) {
      await this.sendToAi(callId, 'staff_lost');
    } else {
      this.arm(callId, 'ring', ringMs, () => this.sendToAi(callId, 'staff_lost'));
      await this.announce(callId);
      this.notifyClosedPages(callId);
    }
    this.watch(callId);
  }

  /** For example when an admin blocks someone in the middle of a call. */
  dropStaff = (callId: string) => this.staffDropped(callId);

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
    await this.db.user.updateMany({ where: { id: user.id }, data: { missedRings: 0 } });
    await this.pushStaff([user.id]);
    await this.reviewRinging(user.shopId!);
  }

  /** With attendance on, only a person who is punched in, or who may work outside, can be online. */
  async setOnline(userId: string, shopId: string, online: boolean): Promise<void> {
    if (online) {
      const allowed = await withDbRetry(() =>
        this.db.user.findFirst({
          where: { id: userId, shopId, isActive: true, OR: [{ outsideOk: true }, { shop: { attendanceOn: false } }, { attendance: { some: { state: 'WORKING' } } }] },
          select: { id: true },
        })
      );
      if (!allowed) throw new AppError(403, 'Punch in first. Then calls can ring for you.');
    }
    await withDbRetry(() => this.db.user.update({ where: { id: userId }, data: { isOnline: online, missedRings: 0 } }));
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
      await this.sendToAi(call.id, call.round > 0 ? 'staff_lost' : connected > 0 ? 'busy' : waitingFor.length === 0 ? 'declined' : 'offline');
    }
  }

  // ---------- AI ----------

  private async sendToAi(callId: string, why: AiReason): Promise<void> {
    const now = Date.now();
    const moved = await withDbRetry(() =>
      this.db.call.updateMany({
        where: { id: callId, status: 'RINGING' },
        data: { status: 'AI_ACTIVE', handledByAi: false, aiReason: why, aiDeadlineAt: new Date(now + this.timings.aiJoinMs) },
      })
    );
    if (moved.count === 0) return; // Someone answered or the customer left first.
    this.disarm(callId, ['ring', 'push']);
    this.reached.delete(callId);

    const call = await withDbRetry(() => this.db.call.findUnique({ where: { id: callId }, include: { shop: true } }));
    if (!call) return;
    if (why === 'no_answer') await this.countMissedRings(call.targetStaffIds.filter((id) => !call.declinedStaffIds.includes(id)));
    if (!call.shop.aiEnabled) {
      await this.finish(callId, why === 'staff_lost' ? 'staff_left' : 'ai_off');
      return;
    }
    await this.callAgent(call);
  }

  private async callAgent(call: Pick<Call, 'id' | 'roomName'>): Promise<void> {
    const callId = call.id;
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
          maxEndsAt: new Date(answeredAt.getTime() + this.timings.maxDurationSec * 1000),
        },
      })
    );
    // A new AI in the same call must not set the clock back to zero.
    if (updated.count > 0) await withDbRetry(() => this.db.call.updateMany({ where: { id: callId, answeredAt: null }, data: { answeredAt } }));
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
    // The customer was already talking: send a new AI once. It reads the saved words and goes on.
    const again = await withDbRetry(() =>
      this.db.call.updateMany({
        where: { id: callId, status: 'AI_ACTIVE', handledByAi: true, aiRestarts: 0 },
        data: { handledByAi: false, aiRestarts: 1, round: { increment: 1 }, aiDeadlineAt: new Date(Date.now() + this.timings.aiJoinMs) },
      })
    );
    if (again.count > 0) {
      this.disarm(callId, ['max']);
      this.misses.delete(callId);
      await this.media.removeAgents(call.roomName);
      await this.callAgent(call);
      return;
    }
    if (call.aiRestarts > 0) {
      // It did talk earlier in this call, so the call was answered.
      await withDbRetry(() => this.db.call.updateMany({ where: { id: callId, status: 'AI_ACTIVE' }, data: { handledByAi: true } }));
      await this.finish(callId, 'ai_failed');
      return;
    }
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
    this.disarm(callId, ALL_TIMERS);
    this.misses.delete(callId);
    this.reached.delete(callId);
    const call = await this.announce(callId);
    if (call) await this.media.closeRoom(call.roomName);
    // Alerts must never disturb a call.
    this.onEnded(callId).catch((err: Error) => console.error(`[call ${callId}] after the end:`, err.message));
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
      // Someone whose part in this call is over must not hear it, for example a blocked person.
      const stranger = people.find((p) => p.identity.startsWith('staff-') && (!call.answeredById || p.identity !== staffIdentity(call.answeredById)));
      if (stranger) await this.media.removePerson(call.roomName, stranger.identity);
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
          if (gone === 'staff_left') await this.staffDropped(callId);
          else if (gone === 'ai_failed') await this.aiFailed(callId);
          else await this.finish(callId, gone);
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
        this.arm(call.id, 'ring', left(call.ringEndsAt), () => this.sendToAi(call.id, call.round > 0 ? 'staff_lost' : 'no_answer'));
        this.notifyClosedPages(call.id);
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
