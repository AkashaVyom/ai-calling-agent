import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { agentCallKey, customerCallKey } from '../auth.js';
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
  const before = JSON.stringify([await prisma.product.findMany(), await prisma.faq.findMany(), await prisma.request.findMany(), await prisma.call.findMany(), await prisma.user.findMany()]);

  const token = await s.login('admin@beta.test');
  const product = { name: 'hacked', category: 'x', priceInr: 1 };
  const answer = { question: 'hacked', answer: 'x' };
  const a = shops.alpha;
  const tries: Array<[string, string, unknown?]> = [
    ['GET', `/api/shop/calls/${c.id}`], ['DELETE', `/api/shop/calls/${c.id}`],
    ['PATCH', `/api/shop/requests/${request.id}`, { status: 'DONE' }],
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
  const settings = { name: 'Gamma', phone: '040', weeklyHours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: null }, aiEnabled: true, ringSeconds: 15 };
  assert.match((await s.api('PUT', '/api/shop/settings', { token, body: settings })).data.shop.openingHours, /Sunday closed/);
  assert.match((await s.api('PUT', '/api/shop/settings', { token, body: { ...settings, weeklyHours: { ...settings.weeklyHours, mon: { open: '10:00', close: '09:00' } } } })).data.error, /after opening/);
  const shown = await s.api('GET', '/api/public/shops/gamma');
  assert.equal(shown.data.shop.name, 'Gamma');
  assert.equal('id' in shown.data.shop, false);
  assert.equal((await s.call('gamma')).res.status, 200);
});

test('blocking someone signs them out at once and frees their customer', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  const admin = await s.login('admin@alpha.test');
  assert.equal((await s.api('PATCH', `/api/shop/team/${shops.alpha.people.one}`, { token: admin, body: { isActive: false } })).status, 200);
  await until(() => !one.socket.connected, 'connection closed');
  assert.equal((await s.api('GET', '/api/shop/calls', { token: one.token })).status, 401);
  assert.equal((await s.api('POST', '/api/auth/login', { body: { email: 'one@alpha.test', password: 'password-1234' } })).status, 403);
  assert.equal((await prisma.call.findUniqueOrThrow({ where: { id: c.id } })).status, 'ENDED');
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
