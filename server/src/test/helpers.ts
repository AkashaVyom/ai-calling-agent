import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { buildApp } from '../app.js';
import { agentCallKey, hashPassword } from '../auth.js';
import { prisma } from '../db.js';
import type { EngineTimings } from '../engine.js';
import type { Media } from '../livekit.js';

if (!/test/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('These tests delete data. Use a separate database with "test" in its name.');
}

/** A pretend LiveKit that remembers who is in each room. */
export class FakeMedia implements Media {
  rooms = new Map<string, Map<string, boolean>>();
  sent: Array<{ room: string; metadata: Record<string, string> }> = [];
  failRooms = false;
  failAgent = false;
  unreachable = false;
  async createRoom(room: string) {
    if (this.failRooms) throw new Error('fake outage');
    this.rooms.set(room, new Map());
  }
  async closeRoom(room: string) {
    this.rooms.delete(room);
  }
  async listPeople(room: string) {
    if (this.unreachable) return null;
    return [...(this.rooms.get(room) ?? [])].map(([identity, isAgent]) => ({ identity, isAgent }));
  }
  async createToken({ identity }: { identity: string }) {
    return { token: `token-for-${identity}`, serverUrl: 'ws://fake' };
  }
  async sendAgent(room: string, metadata: Record<string, string>) {
    if (this.failAgent) throw new Error('fake agent outage');
    this.sent.push({ room, metadata });
  }
  join(room: string, identity: string, isAgent = false) {
    this.rooms.get(room)?.set(identity, isAgent);
  }
  leave(room: string, identity: string) {
    this.rooms.get(room)?.delete(identity);
  }
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(check: () => T | Promise<T>, what: string, ms = 4000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await wait(20);
  }
}

export async function startServer(timings: Partial<EngineTimings> = {}, media = new FakeMedia()) {
  const built = buildApp({
    media,
    timings: { aiJoinMs: 600, maxDurationSec: 60, graceMs: 150, monitorMs: 60_000, recoverMs: 100, ...timings },
  });
  await new Promise<void>((resolve) => built.httpServer.listen(0, resolve));
  const url = `http://127.0.0.1:${(built.httpServer.address() as AddressInfo).port}`;
  const sockets: Socket[] = [];

  async function api(method: string, path: string, options: { token?: string; key?: string; agent?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...options.headers };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.key) headers['x-call-key'] = options.key;
    if (options.agent) {
      headers['x-agent-secret'] = process.env.AGENT_SHARED_SECRET!;
      headers['x-call-key'] = agentCallKey(options.agent);
    }
    const res = await fetch(`${url}${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, data: (await res.json()) as any };
  }

  function open(auth: Record<string, unknown>) {
    const socket = connect(url, { auth, reconnection: false, transports: ['websocket'], forceNew: true });
    sockets.push(socket);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const seen: { state: any; all: any[]; error: string | null; changes: string[] } = { state: null, all: [], error: null, changes: [] };
    socket.on('connect_error', (e) => (seen.error = e.message));
    for (const name of ['staff:state', 'call:state']) {
      socket.on(name, (data) => {
        seen.state = data;
        seen.all.push(data);
      });
    }
    socket.on('shop:changed', (d: { what: string }) => seen.changes.push(d.what));
    return { socket, seen, close: () => socket.disconnect() };
  }

  async function login(email: string, password = 'password-1234') {
    const res = await api('POST', '/api/auth/login', { body: { email, password } });
    if (res.status !== 200) throw new Error(`login failed: ${res.data.error}`);
    return res.data.token as string;
  }

  /** Logs in, opens the page and taps Online. */
  async function staffOnline(email: string) {
    const token = await login(email);
    const page = open({ role: 'staff', token });
    await until(() => page.seen.state, `${email} connected`);
    page.socket.emit('staff:set-online', true);
    await until(() => page.seen.state.isOnline, `${email} online`);
    return { token, ...page };
  }

  async function call(slug = 'alpha') {
    const res = await api('POST', '/api/calls/start', { body: { shopSlug: slug } });
    if (res.status !== 200) return { res, id: '', key: '', room: '' };
    const id = res.data.callId as string;
    const room = (await prisma.call.findUniqueOrThrow({ where: { id } })).roomName;
    return { res, id, key: res.data.key as string, room };
  }

  return {
    ...built, url, api, open, login, staffOnline, call, media,
    async stop() {
      sockets.forEach((s) => s.disconnect());
      built.engine.stop();
      await built.io.close();
      await wait(30);
    },
  };
}

let passwordHash: string | undefined;

/** Two shops with the same kind of data, so a leak between them is easy to see. */
export async function resetData() {
  await prisma.shop.deleteMany();
  await prisma.user.deleteMany();
  passwordHash ??= await hashPassword('password-1234');
  const result: Record<string, { id: string; productId: string; answerId: string; people: Record<string, string> }> = {};
  for (const slug of ['alpha', 'beta']) {
    const shop = await prisma.shop.create({
      data: {
        slug, name: `${slug} shop`, phone: '040 0000', openingHours: 'Every day', ringSeconds: 20,
        products: { create: { name: `${slug} Teak Sofa`, aliases: 'సోఫా, सोफा', category: 'Living Room', priceInr: slug === 'alpha' ? 42000 : 99999, description: '' } },
        faqs: { create: { question: 'Do you deliver?', answer: `${slug} delivers in the city.` } },
        users: {
          create: ['admin', 'one', 'two'].map((n) => ({
            email: `${n}@${slug}.test`, name: `${n} ${slug}`, role: n === 'admin' ? ('ADMIN' as const) : ('STAFF' as const), passwordHash: passwordHash!,
          })),
        },
      },
      include: { users: true, products: true, faqs: true },
    });
    result[slug] = {
      id: shop.id, productId: shop.products[0]!.id, answerId: shop.faqs[0]!.id,
      people: Object.fromEntries(shop.users.map((u) => [u.email.split('@')[0]!, u.id])),
    };
  }
  await prisma.user.create({ data: { email: 'owner@akvl.test', name: 'Owner', role: 'PLATFORM', shopId: null, passwordHash } });
  return result as Record<'alpha' | 'beta', { id: string; productId: string; answerId: string; people: Record<'admin' | 'one' | 'two', string> }>;
}
