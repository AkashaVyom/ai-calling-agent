import type { CallSummary } from './api';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const formatRupees = (value: number) => rupees.format(value);

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(days > 300 ? { year: 'numeric' as const } : {}) })}, ${time}`;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export type Tone = 'staff' | 'ai' | 'missed' | 'live';

/** Turns the saved call into words a shop owner uses. */
export function describeCall(call: CallSummary): { label: string; detail: string; tone: Tone } {
  const why =
    { no_answer: 'Nobody answered in time', declined: 'Staff declined', busy: 'Staff were on other calls', offline: 'Staff were offline', staff_lost: 'The connection to staff was lost' }[call.aiReason ?? ''] ?? '';
  if (call.status === 'RINGING') return { label: 'Ringing now', detail: '', tone: 'live' };
  if (call.status === 'ANSWERED') return { label: `Talking to ${call.answeredBy?.name ?? 'staff'}`, detail: '', tone: 'live' };
  if (call.status === 'AI_ACTIVE') return { label: call.handledByAi ? 'AI is talking now' : 'AI is joining', detail: why, tone: 'live' };
  if (call.answeredBy && call.takenOverAt) return { label: `AI, then ${call.answeredBy.name}`, detail: `${call.answeredBy.name} joined the AI call`, tone: 'staff' };
  if (call.answeredBy) return { label: `Answered by ${call.answeredBy.name}`, detail: call.endReason === 'staff_left' ? 'Staff connection was lost' : '', tone: 'staff' };
  if (call.handledByAi) return { label: 'Answered by AI', detail: call.endReason === 'ai_failed' ? 'AI stopped during the call' : why, tone: 'ai' };
  if (call.endReason === 'customer_hangup' || call.endReason === 'customer_left') return { label: 'Caller left', detail: 'Before anyone answered', tone: 'missed' };
  if (call.endReason === 'customer_wants_message') return { label: 'Chose to leave a message', detail: why, tone: 'missed' };
  const failed = { ai_unavailable: 'AI could not join', ai_off: 'AI is switched off', service_unavailable: 'Call service was not available' }[call.endReason ?? ''];
  return { label: 'Missed', detail: [why, failed].filter(Boolean).join('. '), tone: 'missed' };
}

/** "2026-12-31" becomes "31 Dec 2026", without any time zone surprise. */
export const formatDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
