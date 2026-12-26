import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { agentCallKey, customerCallKey } from '../auth.js';
import { deleteOldCalls } from '../cleanup.js';
import { prisma } from '../db.js';
import { resetData, startServer, until, wait } from './helpers.js';

let shops: Awaited<ReturnType<typeof resetData>>;
let s: Awaited<ReturnType<typeof startServer>>;
beforeEach(async () => {
  shops = await resetData();
  s = await startServer();
});
afterEach(() => s.stop());
after(() => prisma.$disconnect());

test('the old hole is closed: a fake login, another shop or a colleague cannot end a call', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  const tries = [
    await s.api('POST', `/api/calls/${c.id}/hangup`, { headers: { Authorization: 'Bearer junk' } }),
    await s.api('POST', `/api/calls/${c.id}/hangup`, { key: 'junk' }),
    await s.api('POST', `/api/calls/${c.id}/hangup`, { key: customerCallKey('another-call') }),
    await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: 'junk' }),
    await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: await s.login('admin@beta.test') }),
    await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: await s.login('two@alpha.test') }),
    await s.api('POST', `/api/calls/${c.id}/message`, { body: { name: 'x', phone: '9000000000', message: 'x' } }),
    await s.api('POST', `/api/calls/${c.id}/resume`, {}),
  ];
  assert.deepEqual(tries.map((t) => t.status), [403, 403, 403, 401, 404, 404, 403, 403]);
  assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: c.id } })).status, 'ANSWERED');
});

test('an admin of one shop cannot read, change or delete anything in another shop', async () => {
  const c = await s.call('alpha');
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  await s.api('POST', `/api/agent/${c.id}/order`, { agent: c.id, body: { name: 'Private Person', phone: '9000000000', item: 'Sofa', quantity: 1 } });
  await s.api('POST', `/api/calls/${c.id}/hangup`, { key: c.key });
  const request = await prisma.request.findFirstOrThrow();
  const tune = await prisma.shopTune.create({ data: { shopId: shops.alpha.id, name: 'x', mime: 'audio/mpeg', data: new Uint8Array(200) } });
  const before = JSON.stringify([await prisma.product.findMany(), await prisma.faq.findMany(), await prisma.request.findMany(), await prisma.call.findMany(), await prisma.user.findMany()]);

  const token = await s.login('admin@beta.test');
  const product = { name: 'hacked', category: 'x', priceInr: 1 };
  const answer = { question: 'hacked', answer: 'x' };
  const a = shops.alpha;
  const tries: Array<[string, string, unknown?]> = [
    ['GET', `/api/shop/calls/${c.id}`], ['DELETE', `/api/shop/calls/${c.id}`],
    ['PATCH', `/api/shop/requests/${request.id}`, { stage: 'CALLED' }], ['PATCH', `/api/shop/products/${a.productId}/stock`, { inStock: false }],
    ['DELETE', `/api/shop/tunes/${tune.id}`],
    ['PUT', `/api/shop/products/${a.productId}`, product], ['DELETE', `/api/shop/products/${a.productId}`],
    ['PUT', `/api/shop/answers/${a.answerId}`, answer], ['DELETE', `/api/shop/answers/${a.answerId}`],
    ['PATCH', `/api/shop/team/${a.people.one}`, { isActive: false }], ['PATCH', `/api/shop/team/${a.people.admin}`, { resetPassword: true }],
  ];
  for (const [method, path, body] of tries) assert.equal((await s.api(method, path, { token, body })).status, 404, `${method} ${path}`);
  assert.equal(JSON.stringify([await prisma.product.findMany(), await prisma.faq.findMany(), await prisma.request.findMany(), await prisma.call.findMany(), await prisma.user.findMany()]), before);

  // Lists never show the other shop, and trying to name a shop in the request changes nothing.
  for (const path of ['calls', 'requests', 'products', 'answers', 'team', 'settings', 'dashboard']) {
    const { status, data } = await s.api('GET', `/api/shop/${path}?shopId=${a.id}`, { token });
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(data), /alpha|Private Person/, path);
  }
  await s.api('POST', '/api/shop/products', { token, body: { ...product, name: 'mine', shopId: a.id } });
  assert.equal((await prisma.product.findFirstOrThrow({ where: { name: 'mine' } })).shopId, shops.beta.id);
});

test('live updates and ringing stay inside one shop', async () => {
  const alpha = await s.staffOnline('one@alpha.test');
  const beta = await s.staffOnline('one@beta.test');
  await wait(50);
  beta.seen.changes.length = 0;
  const c = await s.call('alpha');
  await until(() => alpha.seen.state.ringing.length === 1, 'alpha rings');
  await wait(80);
  assert.equal(beta.seen.state.ringing.length, 0);
  assert.deepEqual(beta.seen.changes, []);
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: beta.token })).status, 404);
  await s.api('POST', `/api/calls/${c.id}/staff/decline`, { token: beta.token });
  assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: c.id } })).status, 'RINGING');
});

test('live connections need the right key', async () => {
  const c = await s.call();
  for (const auth of [
    { role: 'customer', callId: c.id, key: 'junk' }, { role: 'customer', callId: c.id }, { role: 'staff', token: 'junk' }, {},
    { role: 'staff', token: await s.login('owner@akvl.test') },
  ]) {
    const page = s.open(auth);
    await until(() => page.seen.error, 'refused');
    assert.equal(page.seen.state, null);
  }
});

test('an AI key works for its own call only', async () => {
  const mine = await s.call('alpha');
  const other = await s.call('beta');
  const secret = process.env.AGENT_SHARED_SECRET!;
  const go = (headers: Record<string, string>) => s.api('GET', `/api/agent/${other.id}/context`, { headers });
  assert.equal((await go({ 'x-agent-secret': secret, 'x-call-key': agentCallKey(mine.id) })).status, 401);
  assert.equal((await go({ 'x-agent-secret': secret })).status, 401);
  assert.equal((await go({ 'x-call-key': agentCallKey(other.id) })).status, 401);
  assert.equal((await go({ 'x-agent-secret': secret, 'x-call-key': customerCallKey(other.id) })).status, 401);
});

test('staff can work but only admins change the shop; only the platform login creates shops', async () => {
  const staff = await s.login('one@alpha.test');
  const admin = await s.login('admin@alpha.test');
  const owner = await s.login('owner@akvl.test');
  for (const [method, path, body] of [
    ['POST', '/api/shop/products', { name: 'x', category: 'x', priceInr: 1 }], ['DELETE', `/api/shop/answers/${shops.alpha.answerId}`],
    ['POST', '/api/shop/team', { name: 'x', email: 'x@x.in', role: 'ADMIN' }], ['PUT', '/api/shop/settings', {}],
  ] as Array<[string, string, unknown?]>) {
    assert.equal((await s.api(method, path, { token: staff, body })).status, 403, path);
  }
  for (const token of [staff, admin]) assert.equal((await s.api('GET', '/api/platform/shops', { token })).status, 403);
  // The platform login sees counts, not customers.
  assert.equal((await s.api('GET', '/api/shop/calls', { token: owner })).status, 403);
  assert.equal((await s.api('PATCH', `/api/shop/team/${shops.alpha.people.admin}`, { token: admin, body: { role: 'STAFF' } })).status, 400);
});

test('a new shop from start to first call', async () => {
  const owner = await s.login('owner@akvl.test');
  const body = { name: 'Gamma', slug: 'gamma', phone: '040', adminName: 'Gita', adminEmail: 'Gita@Gamma.test', maxDailyCalls: 5 };
  const made = await s.api('POST', '/api/platform/shops', { token: owner, body });
  assert.equal(made.status, 201);
  assert.match((await s.api('POST', '/api/platform/shops', { token: owner, body })).data.error, /already used/);
  assert.match((await s.api('POST', '/api/platform/shops', { token: owner, body: { ...body, slug: 'Bad Slug!' } })).data.error, /small letters/);
  assert.equal(await prisma.shop.count(), 3);

  let token = await s.login('gita@gamma.test', made.data.temporaryPassword);
  assert.match((await s.api('GET', '/api/shop/products', { token })).data.error, /new password/);
  assert.match((await s.api('POST', '/api/auth/password', { token, body: { current: made.data.temporaryPassword, next: 'short' } })).data.error, /10 characters/);
  const changed = await s.api('POST', '/api/auth/password', { token, body: { current: made.data.temporaryPassword, next: 'gita-new-password' } });
  assert.equal((await s.api('GET', '/api/auth/me', { token })).status, 401, 'old login stops');
  token = changed.data.token;
  assert.deepEqual((await s.api('GET', '/api/shop/products', { token })).data.products, []);

  const added = await s.api('POST', '/api/shop/team', { token, body: { name: 'Hari', email: 'hari@gamma.test', role: 'STAFF' } });
  assert.equal((await s.api('POST', '/api/shop/team', { token, body: { name: 'X', email: 'one@alpha.test', role: 'STAFF' } })).status, 409);
  assert.ok(await s.login('hari@gamma.test', added.data.temporaryPassword));

  const day = { open: '09:00', close: '21:00' };
  const settings = { name: 'Gamma', phone: '040', weeklyHours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: null }, aiEnabled: true, ringSeconds: 15, keepDays: 90, ringTune: 'veena', callerTune: 'flute', recordCalls: true };
  assert.match((await s.api('PUT', '/api/shop/settings', { token, body: settings })).data.shop.openingHours, /Sunday closed/);
  assert.match((await s.api('PUT', '/api/shop/settings', { token, body: { ...settings, weeklyHours: { ...settings.weeklyHours, mon: { open: '10:00', close: '09:00' } } } })).data.error, /after opening/);
  const shown = await s.api('GET', '/api/public/shops/gamma');
  assert.equal(shown.data.shop.name, 'Gamma');
  assert.equal('id' in shown.data.shop, false);
  assert.equal((await s.call('gamma')).res.status, 200);
});

test('blocking someone signs them out at once, and their customer goes to the AI', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  const admin = await s.login('admin@alpha.test');
  assert.equal((await s.api('PATCH', `/api/shop/team/${shops.alpha.people.one}`, { token: admin, body: { isActive: false } })).status, 200);
  await until(() => !one.socket.connected, 'connection closed');
  assert.equal((await s.api('GET', '/api/shop/calls', { token: one.token })).status, 401);
  assert.equal((await s.api('POST', '/api/auth/login', { body: { email: 'one@alpha.test', password: 'password-1234' } })).status, 403);
  assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: c.id } })).status, 'AI_ACTIVE');
});

test('password guessing is slowed down, and errors do not leak internals', async () => {
  const guess = () => s.api('POST', '/api/auth/login', { body: { email: 'admin@alpha.test', password: 'wrong' } });
  const codes = [];
  for (let i = 0; i < 9; i += 1) codes.push((await guess()).status);
  assert.deepEqual(codes, [...Array(8).fill(401), 429]);
  const broken = await fetch(`${s.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(broken.status, 400);
  assert.doesNotMatch(await broken.text(), /JSON|position|at /);
});

test('history filters, pages and requests work', async () => {
  const token = await s.login('admin@alpha.test');
  for (let i = 0; i < 35; i += 1) {
    await prisma.call.create({ data: { shopId: shops.alpha.id, roomName: `old-${i}`, status: i % 5 ? 'MISSED' : 'ENDED', handledByAi: i % 5 === 0, createdAt: new Date(Date.now() - i * 1000) } });
  }
  const page1 = (await s.api('GET', '/api/shop/calls', { token })).data;
  const page2 = (await s.api('GET', `/api/shop/calls?before=${page1.calls.at(-1).id}`, { token })).data;
  assert.deepEqual([page1.calls.length, page1.hasMore, page2.calls.length, page2.hasMore], [30, true, 5, false]);
  assert.equal(new Set([...page1.calls, ...page2.calls].map((c: { id: string }) => c.id)).size, 35);
  assert.equal((await s.api('GET', '/api/shop/calls?show=ai', { token })).data.calls.length, 7);
  assert.equal((await s.api('DELETE', `/api/shop/calls/${page1.calls[0].id}`, { token })).status, 200);

  const c = await s.call();
  await s.api('POST', `/api/calls/${c.id}/message`, { key: c.key, body: { name: 'T', phone: '9000000000', message: 'hello' } });
  const open = (await s.api('GET', '/api/shop/requests', { token })).data.requests;
  assert.equal(open.length, 1);
  await s.api('PATCH', `/api/shop/requests/${open[0].id}`, { token, body: { status: 'DONE' } });
  assert.equal((await s.api('GET', '/api/shop/requests', { token })).data.requests.length, 0);
  assert.equal((await s.api('GET', '/api/shop/requests?status=DONE', { token })).data.requests[0].handledBy.name, 'admin alpha');
});

test('orders move through their steps, and messages stay simple', async () => {
  const token = await s.login('one@alpha.test');
  const c = await s.call();
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  await s.api('POST', `/api/agent/${c.id}/order`, { agent: c.id, body: { name: 'T', phone: '9000000000', items: [{ product: 'sofa', quantity: 2 }] } });
  const list = async (status: string) => (await s.api('GET', `/api/shop/requests?status=${status}`, { token })).data.requests;
  const [order] = await list('OPEN');
  assert.deepEqual([order.orderNo, order.stage, order.totalInr, order.items[0].quantity], [101, 'NEW', 84000, 2]);
  const move = (body: unknown) => s.api('PATCH', `/api/shop/requests/${order.id}`, { token, body });
  for (const stage of ['CALLED', 'CONFIRMED']) {
    await move({ stage });
    assert.equal((await list('OPEN'))[0].stage, stage);
  }
  await move({ stage: 'DELIVERED' });
  assert.equal((await list('OPEN')).length, 0);
  assert.equal((await list('DONE'))[0].handledBy.name, 'one alpha');
  await move({ stage: 'CALLED' });
  assert.equal((await list('OPEN')).length, 1, 'a mistake can be undone');
  assert.equal((await move({ status: 'DONE' })).status, 404, 'an order has steps, not just done');
  assert.equal((await move({ stage: 'LOST' })).status, 400);
});

test('adding products from a file: new ones added, same names updated, bad rows refused as a whole', async () => {
  const token = await s.login('admin@alpha.test');
  const row = (name: string, priceInr: unknown) => ({ name, category: 'New', priceInr, description: '', aliases: 'కొత్త' });
  const send = (rows: unknown, t = token) => s.api('POST', '/api/shop/products/import', { token: t, body: { rows } });
  assert.deepEqual((await send([row('ALPHA teak sofa', 40000), row('Lamp', 500), row('Lamp', 550)])).data, { added: 1, updated: 1, problems: [] });
  const mine = await prisma.product.findMany({ where: { shopId: shops.alpha.id }, orderBy: { priceInr: 'asc' } });
  assert.deepEqual(mine.map((p) => p.priceInr), [550, 40000]);
  assert.equal((await send([row('Good', 1), row('Bad', 'free')])).status, 400);
  assert.equal(await prisma.product.count({ where: { name: 'Good' } }), 0);
  assert.equal((await send(Array.from({ length: 1000 }, (_, i) => row(`Item ${i} with a longer name`, i)))).data.added, 1000);
  assert.equal((await send(Array.from({ length: 1001 }, (_, i) => row(`x${i}`, i)))).status, 400);
  assert.equal((await send([row('x', 1)], await s.login('one@alpha.test'))).status, 403);
  assert.equal(await prisma.product.count({ where: { shopId: shops.beta.id } }), 1);
  // Staff can change stock but not prices.
  assert.equal((await s.api('PATCH', `/api/shop/products/${shops.alpha.productId}/stock`, { token: await s.login('two@alpha.test'), body: { inStock: false } })).status, 200);
});

test('tunes: real music only, own shop only, and deleting one never leaves silence', async () => {
  const token = await s.login('admin@alpha.test');
  const upload = async (bytes: Uint8Array, name = 'My tune', t = token) => {
    const res = await fetch(`${s.url}/api/shop/tunes?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(bytes) });
    return { status: res.status, data: (await res.json()) as { error?: string; tune?: { id: string } } };
  };
  const mp3 = new Uint8Array(5000);
  mp3.set([0x49, 0x44, 0x33]);
  assert.match((await upload(new TextEncoder().encode('<script>alert(1)</script>'.repeat(20)))).data.error!, /music file/);
  assert.equal((await upload(new Uint8Array(3 * 1024 * 1024))).status, 413);
  const id = (await upload(mp3)).data.tune!.id;
  const played = await fetch(`${s.url}/api/public/tunes/${id}`);
  assert.equal(played.headers.get('content-type'), 'audio/mpeg');
  assert.match(played.headers.get('cache-control')!, /immutable/);
  assert.equal((await played.arrayBuffer()).byteLength, 5000);

  const settings = (await s.api('GET', '/api/shop/settings', { token })).data.shop;
  const day = { open: '09:00', close: '21:00' };
  const save = (t: string, change: object) => s.api('PUT', '/api/shop/settings', { token: t, body: { ...settings, description: '', weeklyHours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }, ...change } });
  assert.equal((await save(token, { ringTune: `custom:${id}`, callerTune: 'none' })).status, 200);
  assert.equal((await s.api('GET', '/api/auth/me', { token })).data.user.shop.ringTune, `custom:${id}`);
  assert.equal((await s.api('GET', '/api/public/shops/alpha')).data.shop.callerTune, 'none');
  assert.equal((await save(token, { ringTune: 'none' })).status, 400, 'staff must hear a ring');
  assert.equal((await save(await s.login('admin@beta.test'), { ringTune: `custom:${id}` })).status, 400, 'not another shop');
  assert.equal((await s.api('DELETE', `/api/shop/tunes/${id}`, { token })).status, 200);
  assert.equal((await prisma.shop.findUniqueOrThrow({ where: { id: shops.alpha.id } })).ringTune, 'veena');
  for (let i = 0; i < 5; i += 1) await upload(mp3);
  assert.match((await upload(mp3)).data.error!, /up to 5/);
});

test('old calls are deleted by each shop\'s own rule, but unfinished orders stay', async () => {
  const old = (days: number) => new Date(Date.now() - days * 86_400_000);
  const add = (shopId: string, days: number, status: 'OPEN' | 'DONE' | null) =>
    prisma.call.create({
      data: {
        shopId, roomName: `r${Math.random()}`, status: 'ENDED', handledByAi: true, createdAt: old(days),
        transcript: { create: { clientId: 'a', role: 'ai', text: 'x' } },
        ...(status ? { requests: { create: { clientId: 'b', type: 'MESSAGE', status, name: 'T', phone: '9000000000' } } } : {}),
      },
    });
  await prisma.shop.update({ where: { id: shops.beta.id }, data: { keepDays: 0 } });
  const keep = [await add(shops.alpha.id, 89, null), await add(shops.alpha.id, 91, 'OPEN'), await add(shops.beta.id, 900, null)];
  await add(shops.alpha.id, 91, null);
  await add(shops.alpha.id, 200, 'DONE');
  assert.equal(await deleteOldCalls(), 2);
  assert.deepEqual((await prisma.call.findMany()).map((c) => c.id).sort(), keep.map((c) => c.id).sort());
  assert.equal(await prisma.transcriptLine.count(), 3);
});

test('staff write the order of a call: same number, own prices, shown to that customer at once', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  const page = s.open({ role: 'customer', callId: c.id, key: c.key });
  const orders: Array<{ orderNo: number; stage: string; totalInr: number; shop: { name: string } }> = [];
  page.socket.on('call:order', (o) => orders.push(o));
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  await until(() => page.seen.state?.phase === 'staff', 'talking');
  const body = { name: 'Test', phone: '+91 90000 00000', confirmed: true, items: [{ name: 'alpha Teak Sofa', quantity: 2, priceInr: 40000 }, { name: 'Polish, made to order', quantity: 1, priceInr: 500 }] };
  const put = (token: string, change: object = {}, id = c.id) => s.api('PUT', `/api/shop/calls/${id}/order`, { token, body: { ...body, ...change } });
  assert.equal((await put(one.token)).data.orderNo, 101);
  await until(() => orders.length === 1, 'customer sees the order');
  assert.deepEqual([orders[0]!.orderNo, orders[0]!.stage, orders[0]!.totalInr, orders[0]!.shop.name], [101, 'CONFIRMED', 80500, 'alpha shop']);
  assert.equal((await put(one.token, { items: [body.items[0]] })).data.orderNo, 101, 'editing keeps the number');
  assert.equal(await prisma.orderItem.count(), 1);
  assert.equal((await put(one.token, { phone: '12' })).status, 400);
  assert.equal((await put(one.token, { items: [] })).status, 400);
  assert.equal((await put(await s.login('admin@beta.test'))).status, 404, 'not another shop');
  // A finished order cannot be changed by accident.
  const [order] = (await s.api('GET', '/api/shop/requests', { token: one.token })).data.requests;
  await s.api('PATCH', `/api/shop/requests/${order.id}`, { token: one.token, body: { stage: 'DELIVERED' } });
  assert.equal((await put(one.token)).status, 409);
  await until(() => orders.at(-1)!.stage === 'DELIVERED', 'step shown too');
  // The AI is still writing its own order: wait for it.
  const ai = await s.call('beta');
  assert.equal((await put(await s.login('admin@beta.test'), {}, ai.id)).status, 409);
});

test('recording: only with the notice, only by the person who answered, and only they and the admin can listen', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const start = async (sawRecordingNotice: boolean) => (await s.api('POST', '/api/calls/start', { body: { shopSlug: 'alpha', sawRecordingNotice } })).data.callId as string;
  const part = async (id: string, seq: number, token = one.token, bytes = new Uint8Array([seq, 1, 2]), session = 'session-0001') =>
    (await fetch(`${s.url}/api/calls/${id}/staff/recording/${session}/${seq}?mime=audio/webm`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(bytes) })).status;

  const unseen = await start(false);
  assert.equal((await s.api('POST', `/api/calls/${unseen}/staff/accept`, { token: one.token })).data.record, false);
  assert.equal(await part(unseen, 0), 409, 'no notice, no recording');
  await s.api('POST', `/api/calls/${unseen}/staff/end`, { token: one.token });

  const id = await start(true);
  assert.equal(await part(id, 0), 409, 'not before someone answers');
  assert.equal((await s.api('POST', `/api/calls/${id}/staff/accept`, { token: one.token })).data.record, true);
  const two = await s.login('two@alpha.test');
  assert.equal(await part(id, 0, two), 409, 'not by a colleague');
  // Parts may arrive in any order, twice, and just after the call.
  assert.deepEqual(await Promise.all([part(id, 1), part(id, 0), part(id, 1)]), [200, 200, 200]);
  await s.api('POST', `/api/calls/${id}/staff/end`, { token: one.token });
  assert.equal(await part(id, 2), 200);
  assert.equal(await part(id, 3, one.token, new Uint8Array(500 * 1024)), 413);

  const admin = await s.login('admin@alpha.test');
  const detail = async (token: string) => (await s.api('GET', `/api/shop/calls/${id}`, { token })).data.call;
  const [recording] = (await detail(admin)).recordings;
  const listen = (token: string) => fetch(`${s.url}/api/shop/calls/${id}/recordings/${recording.id}`, { headers: { Authorization: `Bearer ${token}` } });
  const sound = await listen(admin);
  assert.equal(sound.headers.get('content-type'), 'audio/webm');
  assert.deepEqual([...new Uint8Array(await sound.arrayBuffer())], [0, 1, 2, 1, 1, 2, 2, 1, 2]);
  assert.equal((await listen(one.token)).status, 200);
  assert.deepEqual([(await detail(two)).hasRecording, (await detail(two)).recordings, (await listen(two)).status], [true, [], 404]);
  assert.equal((await listen(await s.login('admin@beta.test'))).status, 404);
  // Long after the call nothing can be added, and deleting the call deletes the sound.
  await prisma.call.update({ where: { id }, data: { endedAt: new Date(Date.now() - 10 * 60_000) } });
  assert.equal(await part(id, 4), 409);
  await s.api('DELETE', `/api/shop/calls/${id}`, { token: admin });
  assert.equal(await prisma.recordingChunk.count(), 0);
  // Switched off means off, also with the notice.
  await prisma.shop.updateMany({ data: { recordCalls: false } });
  const off = await start(true);
  assert.equal((await s.api('POST', `/api/calls/${off}/staff/accept`, { token: one.token })).data.record, false);
});
