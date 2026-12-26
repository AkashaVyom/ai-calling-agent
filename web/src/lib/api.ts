const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const TOKEN_KEY = 'ai_calling_staff_token';

export const serverUrl = () => API_BASE || window.location.origin;

function storage(action: (store: Storage) => string | null | void): string | null {
  try {
    return action(sessionStorage) ?? null;
  } catch {
    return null; // Private windows may refuse storage. The app still works until the page closes.
  }
}
export const remember = (key: string, value: string | null) =>
  void storage((s) => (value === null ? s.removeItem(key) : s.setItem(key, value)));
export const recall = (key: string) => storage((s) => s.getItem(key));

function lasting(action: (store: Storage) => string | null | void): string | null {
  try {
    return action(localStorage) ?? null;
  } catch {
    return null;
  }
}

let token = recall(TOKEN_KEY) ?? lasting((s) => s.getItem(TOKEN_KEY));
export const getToken = () => token;
export function setToken(next: string | null): void {
  token = next;
  remember(TOKEN_KEY, next);
  if (next === null) lasting((s) => s.removeItem(TOKEN_KEY));
  else if (lasting((s) => s.getItem(TOKEN_KEY))) keepLogin();
}
/** A tapped notification opens a new page. Without this, that page would ask for the password while the customer waits. */
export const keepLogin = () => void lasting((s) => { if (token) s.setItem(TOKEN_KEY, token); });

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: { body?: unknown; callKey?: string } = {}
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      method,
      headers: {
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.callKey ? { 'x-call-key': options.callKey } : token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'We cannot reach the server. Please check your internet and try again.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || data === null) {
    if (res.status === 401 && token && !options.callKey) window.dispatchEvent(new Event('avl:signed-out'));
    throw new ApiError(res.ok ? 502 : res.status, data?.error ?? 'The server is not ready yet. Please try again in a moment.');
  }
  return data;
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');

// ---------- what the server sends ----------

export interface User {
  id: string; email: string; name: string; role: 'ADMIN' | 'STAFF' | 'PLATFORM'; mustChangePassword: boolean;
  shop: { id: string; slug: string; name: string; status: 'ACTIVE' | 'PAUSED'; ringTune: string; attendanceOn: boolean } | null;
}
export interface PublicShop {
  slug: string; name: string; phone: string; openingHours: string; description: string | null;
  openStatus: { isOpen: boolean; text: string } | null; isPaused: boolean; aiEnabled: boolean; callerTune: string; recordCalls: boolean; emailOn: boolean;
}
export interface ShownProduct { id: string; name: string; description: string; priceInr: number; listPriceInr: number | null; offerText: string | null; available: boolean; photos: string[] }
export interface EmailState { callId: string; email: string | null; verified: boolean; sent: boolean; ask?: boolean; suggested?: string }
export interface CallView {
  callId: string; phase: 'ringing' | 'ai-joining' | 'ai' | 'staff' | 'ended'; step: number;
  reason: string | null; again: boolean; offerForm: boolean; recorded: boolean; answeredAt: string | null; endsAt: string | null; now: string;
}
export interface CallSummary {
  id: string; status: string; customerName: string | null; productName: string | null; takenOverAt: string | null; handledByAi: boolean; aiReason: string | null; endReason: string | null;
  createdAt: string; answeredAt: string | null; endedAt: string | null; answeredBy: { name: string } | null; _count: { requests: number };
}
export type OrderStage = 'NEW' | 'CALLED' | 'CONFIRMED' | 'DELIVERED' | 'CANCELLED';
export interface ShopRequest {
  id: string; callId: string; type: 'ORDER' | 'MESSAGE' | 'CALLBACK'; status: 'OPEN' | 'DONE'; name: string; phone: string;
  orderNo: number | null; stage: OrderStage | null; totalInr: number | null; message: string | null;
  items: Array<{ id: string; name: string; quantity: number; priceInr: number | null; listPriceInr: number | null; offerText: string | null }>; bulk: boolean;
  email: { address: string; verified: boolean; state: 'none' | 'waiting' | 'sent' | 'failed' } | null; handledById: string | null; createdAt: string; handledAt: string | null; handledBy?: { name: string } | null;
}
export interface CallDetail extends CallSummary {
  transcript: Array<{ id: string; role: 'customer' | 'ai'; text: string; latencyMs: number | null; spokenAt: string }>;
  requests: ShopRequest[];
  tickets: Array<{ id: string; number: number; problem: string; status: TicketStatus }>;
  hasRecording: boolean;
  recordings: Array<{ id: string; createdAt: string }>;
}
export interface Product { id: string; name: string; aliases: string; category: string; priceInr: number; description: string; isActive: boolean; inStock: boolean;
  stock: number | null; held: number; lowStockAt: number; checkedAt: string | null; free: number | null; available: boolean; oldCount: boolean; featured: boolean; photos: string[];
  offers: Array<{ minQty: number; priceInr: number; text: string }>;
}
export interface StockChange { id: string; byName: string; orderNo: number | null; change: number; stockAfter: number; reason: string; note: string; createdAt: string }
export interface Offer { id: string; productId: string; product: { name: string; priceInr: number }; type: 'FIXED_PRICE' | 'PERCENT_OFF'; value: number; minQty: number; from: string; until: string; state: 'later' | 'now' | 'over' }
export type TicketStatus = 'OPEN' | 'CLAIMED' | 'WAITING_CUSTOMER' | 'SOLVED';
export interface Ticket {
  id: string; number: number; callId: string | null; name: string; phone: string; problem: string; source: 'ai' | 'form' | 'staff'; status: TicketStatus;
  owner: { id: string; name: string } | null; dueAt: string; solvedNote: string | null; solvedBy: string | null; solvedAt: string | null; createdAt: string;
}
export interface AttendanceRow {
  id: string; user: { name: string }; punchInAt: string; punchOutAt: string | null; state: 'WORKING' | 'BREAK' | 'FINISHED'; distanceM: number | null; breakSec: number; flag: string;
  fixes: Array<{ id: string; byName: string; reason: string; oldIn: string; oldOut: string | null; createdAt: string }>;
}
export interface ImportAnswer { added: number; updated: number; problems: string[] }
export interface Tune { id: string; name: string }
export interface Answer { id: string; question: string; aliases: string; answer: string; isActive: boolean }
export interface Person {
  id: string; name: string; email: string; role: 'ADMIN' | 'STAFF'; isActive: boolean; mustChangePassword: boolean; presence: 'online' | 'on-call' | 'offline';
  outsideOk: boolean; work: { state: 'WORKING' | 'BREAK'; punchInAt: string } | null;
}
export type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type WeeklyHours = Record<Day, { open: string; close: string } | null>;
export interface ShopSettings {
  slug: string; name: string; phone: string; description: string | null; openingHours: string; weeklyHours: WeeklyHours | null;
  aiEnabled: boolean; ringSeconds: number; maxDailyCalls: number; status: 'ACTIVE' | 'PAUSED';
  keepDays: number; ringTune: string; callerTune: string; recordCalls: boolean;
  alertEmails: string; alertAllCalls: boolean; telegramChatName: string | null; attendanceOn: boolean; placeSet: boolean; radiusM: number;
  bulkQuantity: number | null; bulkTotalInr: number | null; ticketHours: number; showMore: boolean;
}
