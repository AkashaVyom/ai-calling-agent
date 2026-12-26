import { z } from 'zod';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
const DAY_NAMES: Record<Day, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 10:00.');
const daySchema = z
  .object({ open: time, close: time })
  .refine((d) => d.close > d.open, 'Closing time must be after opening time.')
  .nullable();
export const weeklyHoursSchema = z.object({
  mon: daySchema, tue: daySchema, wed: daySchema, thu: daySchema, fri: daySchema, sat: daySchema, sun: daySchema,
});
export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;

export function formatTime(value: string): string {
  const [h, m] = value.split(':').map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Monday to Saturday 10:00 AM to 8:00 PM; Sunday closed" */
export function describeHours(hours: WeeklyHours): string {
  const parts: string[] = [];
  let start = 0;
  const key = (i: number) => JSON.stringify(hours[DAYS[i]!]);
  for (let i = 1; i <= DAYS.length; i += 1) {
    if (i < DAYS.length && key(i) === key(start)) continue;
    const day = hours[DAYS[start]!];
    const label =
      i - 1 === start ? DAY_NAMES[DAYS[start]!] : `${DAY_NAMES[DAYS[start]!]} to ${DAY_NAMES[DAYS[i - 1]!]}`;
    parts.push(day ? `${label} ${formatTime(day.open)} to ${formatTime(day.close)}` : `${label} closed`);
    start = i;
  }
  return parts.join('; ');
}

function localNow(timezone: string, now: Date): { day: Day; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { day: get('weekday').toLowerCase().slice(0, 3) as Day, time: `${get('hour')}:${get('minute')}` };
}

/** Null when the shop has not set hours day by day, because then we do not know. */
export function openStatus(raw: unknown, timezone: string, now = new Date()): { isOpen: boolean; text: string } | null {
  const parsed = weeklyHoursSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { day, time: clock } = localNow(timezone, now);
  const today = parsed.data[day];
  if (today && clock >= today.open && clock < today.close) {
    return { isOpen: true, text: `Open now, until ${formatTime(today.close)}` };
  }
  if (today && clock < today.open) return { isOpen: false, text: `Closed now, opens today at ${formatTime(today.open)}` };
  const index = DAYS.indexOf(day);
  for (let i = 1; i <= 7; i += 1) {
    const nextDay = DAYS[(index + i) % 7]!;
    const next = parsed.data[nextDay];
    if (next) {
      return { isOpen: false, text: `Closed now, opens ${i === 1 ? 'tomorrow' : DAY_NAMES[nextDay]} at ${formatTime(next.open)}` };
    }
  }
  return { isOpen: false, text: 'Closed' };
}

/** Midnight at the start of today in the shop's own time zone. */
export function startOfDay(timezone: string, now = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const sinceMidnight = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000 + now.getMilliseconds();
  return new Date(now.getTime() - sinceMidnight);
}

/** The next moment the shop is open. Now, when it is open or the hours are not known. */
export function nextOpen(raw: unknown, timezone: string, from = new Date()): Date {
  for (let at = from.getTime(), i = 0; i < 8 * 96; i += 1) {
    if (openStatus(raw, timezone, new Date(at))?.isOpen !== false) return new Date(at);
    at = Math.floor(at / 900_000) * 900_000 + 900_000; // Every quarter of an hour
  }
  return from;
}

const LONGEST_SHIFT_MS = 14 * 3_600_000;

/** When a working period that started now must end by itself: at closing time, or after 14 hours. */
export function shiftEnd(raw: unknown, timezone: string, from: Date): Date {
  const latest = from.getTime() + LONGEST_SHIFT_MS;
  const parsed = weeklyHoursSchema.safeParse(raw);
  if (parsed.success) {
    for (const start of [startOfDay(timezone, from), startOfDay(timezone, new Date(from.getTime() + 24 * 3_600_000))]) {
      const day = parsed.data[localNow(timezone, new Date(start.getTime() + 12 * 3_600_000)).day];
      if (!day) continue;
      const [h, m] = day.close.split(':').map(Number) as [number, number];
      const close = start.getTime() + (h * 60 + m) * 60_000;
      if (close > from.getTime()) return new Date(Math.min(close, latest));
    }
  }
  return new Date(latest);
}
