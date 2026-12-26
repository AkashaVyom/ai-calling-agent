import { prisma, withDbRetry } from './db.js';
import type { CallEngine } from './engine.js';
import { AppError } from './errors.js';
import { shiftEnd } from './hours.js';
import type { Jobs } from './jobs.js';
import type { Live } from './live.js';
import type { CurrentUser } from './middleware.js';

export interface Place { lat: number; lng: number; accuracy: number }
const WORST_ACCURACY_M = 100;
const EDGE = 1.5;

/** The shortest way over the ground between two places, in metres. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Uses the position once to work out the distance. The position itself is never saved or logged. */
export function checkPlace(shop: { lat: number | null; lng: number | null; radiusM: number }, place: Place): { distance: number; flag: 'none' | 'near_edge' } {
  if (shop.lat === null || shop.lng === null) throw new AppError(409, 'Your admin has not set the shop position yet.');
  const distance = Math.round(distanceM({ lat: shop.lat, lng: shop.lng }, place));
  if (distance > shop.radiusM * EDGE && distance - place.accuracy > shop.radiusM) throw new AppError(403, `You are about ${distance < 1000 ? `${distance} m` : `${(distance / 1000).toFixed(1)} km`} from the shop. Punch in works within ${shop.radiusM} m.`);
  if (place.accuracy > WORST_ACCURACY_M) throw new AppError(400, 'Your phone does not know its place well enough. Stand near the door, turn on precise location and try again. If it still fails, ask your admin.');
  if (distance <= shop.radiusM) return { distance, flag: 'none' };
  // A little outside: believe the person only if the phone's own uncertainty can explain it.
  if (distance <= shop.radiusM * EDGE && distance - place.accuracy <= shop.radiusM) return { distance, flag: 'near_edge' };
  throw new AppError(403, `You are about ${distance} m from the shop. Punch in works within ${shop.radiusM} m.`);
}

const OPEN = { state: { not: 'FINISHED' as const } };

export class Team {
  constructor(
    private readonly live: Live,
    private readonly engine: CallEngine,
    private readonly jobs: Jobs
  ) {}

  private shop = (id: string) => withDbRetry(() => prisma.shop.findUniqueOrThrow({ where: { id } }));
  current = (userId: string) => withDbRetry(() => prisma.attendance.findFirst({ where: { userId, ...OPEN } }));

  private async begin(user: { id: string; shopId: string }, data: { distanceM: number | null; flag: string }) {
    try {
      await prisma.attendance.create({ data: { userId: user.id, shopId: user.shopId, ...data } });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw new AppError(409, 'You are already punched in.');
      throw err;
    }
    await this.engine.setOnline(user.id, user.shopId, true);
    this.jobs.soon(); // Sets the alarm for closing time.
  }

  async punchIn(user: CurrentUser, place: Place): Promise<void> {
    const shop = await this.shop(user.shopId!);
    if (!shop.attendanceOn) throw new AppError(409, 'Attendance is switched off.');
    const { distance, flag } = checkPlace(shop, place);
    await this.begin({ id: user.id, shopId: shop.id }, { distanceM: distance, flag });
  }

  /** For a phone whose location does not work. The admin's word is enough, and it is marked. */
  async approve(shopId: string, userId: string): Promise<void> {
    const person = await prisma.user.findFirst({ where: { id: userId, shopId, isActive: true }, select: { id: true } });
    if (!person) throw new AppError(404, 'We could not find this person.');
    if (!(await this.shop(shopId)).attendanceOn) throw new AppError(409, 'Attendance is switched off.');
    await this.begin({ id: userId, shopId }, { distanceM: null, flag: 'approved' });
  }

  async startBreak(user: CurrentUser): Promise<void> {
    const changed = await prisma.attendance.updateMany({ where: { userId: user.id, state: 'WORKING' }, data: { state: 'BREAK', breakStartAt: new Date() } });
    if (changed.count === 0) throw new AppError(409, 'You are not punched in.');
    await this.engine.setOnline(user.id, user.shopId!, false);
  }

  async endBreak(user: CurrentUser, place: Place): Promise<void> {
    const now = await this.current(user.id);
    if (now?.state !== 'BREAK') throw new AppError(409, 'You are not on a break.');
    const { flag } = checkPlace(await this.shop(user.shopId!), place);
    const changed = await prisma.attendance.updateMany({
      where: { id: now.id, state: 'BREAK' },
      data: { state: 'WORKING', breakStartAt: null, breakSec: { increment: breakSeconds(now.breakStartAt, new Date()) }, ...(flag === 'near_edge' && now.flag === 'none' ? { flag } : {}) },
    });
    if (changed.count > 0) await this.engine.setOnline(user.id, user.shopId!, true);
  }

  /** Works from anywhere. Outside the shop it is only marked. */
  async punchOut(user: CurrentUser, place?: Place): Promise<void> {
    const now = await this.current(user.id);
    if (!now) throw new AppError(409, 'You are not punched in.');
    const shop = await this.shop(user.shopId!);
    const away = place && shop.lat !== null && shop.lng !== null && distanceM({ lat: shop.lat, lng: shop.lng }, place) - place.accuracy > shop.radiusM;
    await this.finish(now, new Date(), away ? 'out_away' : undefined);
  }

  private async finish(row: { id: string; userId: string; shopId: string; state: string; breakStartAt: Date | null }, at: Date, flag?: string): Promise<void> {
    const changed = await prisma.attendance.updateMany({
      where: { id: row.id, ...OPEN },
      data: { state: 'FINISHED', punchOutAt: at, breakStartAt: null, breakSec: { increment: row.state === 'BREAK' ? breakSeconds(row.breakStartAt, at) : 0 }, ...(flag ? { flag } : {}) },
    });
    if (changed.count > 0) await this.engine.setOnline(row.userId, row.shopId, false);
  }

  /** The old values stay in the history. */
  async correct(shopId: string, id: string, fix: { punchInAt: Date; punchOutAt: Date | null; reason: string }, byName: string): Promise<void> {
    const row = await prisma.attendance.findFirst({ where: { id, shopId } });
    if (!row) throw new AppError(404, 'We could not find this record.');
    if (fix.punchInAt > new Date() || (fix.punchOutAt && fix.punchOutAt > new Date())) throw new AppError(400, 'The time cannot be in the future.');
    if (fix.punchOutAt && fix.punchOutAt <= fix.punchInAt) throw new AppError(400, 'Punch out must be after punch in.');
    if (row.state === 'FINISHED' && !fix.punchOutAt) throw new AppError(400, 'Please enter the punch out time.');
    await prisma.$transaction([
      prisma.attendanceFix.create({ data: { attendanceId: id, byName, reason: fix.reason, oldIn: row.punchInAt, oldOut: row.punchOutAt, newIn: fix.punchInAt, newOut: fix.punchOutAt } }),
      prisma.attendance.update({ where: { id }, data: { punchInAt: fix.punchInAt, flag: 'corrected', ...(fix.punchOutAt ? { punchOutAt: fix.punchOutAt, state: 'FINISHED', breakStartAt: null } : {}) } }),
    ]);
    if (fix.punchOutAt && row.state !== 'FINISHED') await this.engine.setOnline(row.userId, shopId, false);
    this.live.shopChanged(shopId, 'team');
  }

  /** The switch was turned on: from now on only people who punched in, or who may work outside, can ring. */
  async switchedOn(shopId: string): Promise<void> {
    const people = await prisma.user.findMany({ where: { shopId, isOnline: true, outsideOk: false, attendance: { none: { state: 'WORKING' } } }, select: { id: true } });
    for (const { id } of people) await this.engine.setOnline(id, shopId, false);
  }

  /** Ends working periods at closing time, also when the server was asleep at that moment. A running call is never cut. */
  readonly closeDue = async (now: Date): Promise<Date | null> => {
    const open = await withDbRetry(() =>
      prisma.attendance.findMany({ where: OPEN, include: { shop: { select: { weeklyHours: true, timezone: true } }, user: { select: { answeredCalls: { where: { status: 'ANSWERED' }, select: { id: true }, take: 1 } } } } })
    );
    let next = Infinity;
    for (const row of open) {
      const end = shiftEnd(row.shop.weeklyHours, row.shop.timezone, row.punchInAt);
      if (end > now) next = Math.min(next, end.getTime());
      else if (row.user.answeredCalls.length > 0) next = Math.min(next, now.getTime() + 60_000);
      else await this.finish(row, end, row.flag === 'none' || row.flag === 'near_edge' ? 'auto_closed' : undefined);
    }
    return Number.isFinite(next) ? new Date(next) : null;
  };
}

const breakSeconds = (start: Date | null, end: Date) => (start ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000)) : 0);
