import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { agentCallKey } from '../auth.js';
import { prisma } from '../db.js';
import { customerIdentity, staffIdentity } from '../engine.js';
import { resetData, startServer, until, wait } from './helpers.js';

let shops: Awaited<ReturnType<typeof resetData>>;
let s: Awaited<ReturnType<typeof startServer>>;
beforeEach(async () => {
  shops = await resetData();
  s = await startServer();
});
afterEach(() => s.stop());
after(() => prisma.$disconnect());

const get = (id: string) => prisma.call.findUniqueOrThrow({ where: { id } });
const customer = (c: { id: string; key: string }) => s.open({ role: 'customer', callId: c.id, key: c.key });
async function aiCall(slug = 'alpha') {
  const c = await s.call(slug);
  assert.equal((await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id })).status, 200);
  return c;
}

test('staff ring first, one answers, both sides see it, and nothing said is saved', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const two = await s.staffOnline('two@alpha.test');
  const c = await s.call();
  assert.equal(c.res.data.state.phase, 'ringing');
  const page = customer(c);
  await until(() => one.seen.state.ringing.length === 1 && two.seen.state.ringing.length === 1, 'both ring');
  const accepted = await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  assert.equal(accepted.data.token, `token-for-${staffIdentity(shops.alpha.people.one)}`);
  await until(() => page.seen.state?.phase === 'staff', 'customer sees staff');
  await until(() => two.seen.state.ringing.length === 0, 'the other phone stops');
  const late = await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: two.token });
  assert.equal(late.status, 409);
  assert.match(late.data.error, /one alpha already answered/);
  assert.equal(s.media.sent.length, 0);
  // Even with a valid key, the AI program cannot touch a staff call.
  for (const path of ['ready', 'transcript', 'order', 'search']) {
    assert.equal((await s.api('POST', `/api/agent/${c.id}/${path}`, { agent: c.id, body: {} })).status, 403);
  }
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: one.token })).status, 200);
  await until(() => page.seen.state.phase === 'ended', 'customer sees the end');
  assert.equal((await get(c.id)).status, 'ENDED');
  assert.equal(await prisma.transcriptLine.count(), 0);
});

test('20 people tapping Accept at once: exactly one wins', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const two = await s.staffOnline('two@alpha.test');
  const c = await s.call();
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: i % 2 ? one.token : two.token })));
  const winner = (await get(c.id)).answeredById;
  results.forEach((r, i) => assert.equal(r.status === 200, winner === shops.alpha.people[i % 2 ? 'one' : 'two']));
});

test('one person cannot take two calls at the same moment', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const [a, b] = await Promise.all([s.call(), s.call()]);
  const results = await Promise.all([a, b].map((c) => s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  // The other caller does not keep ringing an empty desk.
  const other = results[0]!.status === 200 ? b : a;
  await until(async () => (await get(other.id)).status === 'AI_ACTIVE', 'other call goes to AI');
  assert.equal((await get(other.id)).aiReason, 'busy');
});

test('AI takes over for: nobody online, everyone busy, everyone declined, going offline, page closed, no answer', async () => {
  assert.equal((await get((await s.call()).id)).aiReason, 'offline');

  const one = await s.staffOnline('one@alpha.test');
  const busy = await s.call();
  await s.api('POST', `/api/calls/${busy.id}/staff/accept`, { token: one.token });
  assert.equal((await get((await s.call()).id)).aiReason, 'busy');
  await s.api('POST', `/api/calls/${busy.id}/staff/end`, { token: one.token });

  const two = await s.staffOnline('two@alpha.test');
  const declined = await s.call();
  await s.api('POST', `/api/calls/${declined.id}/staff/decline`, { token: one.token });
  assert.equal((await get(declined.id)).status, 'RINGING');
  await until(() => one.seen.state.ringing.length === 0, 'declined call leaves that screen');
  await s.api('POST', `/api/calls/${declined.id}/staff/decline`, { token: two.token });
  assert.equal((await get(declined.id)).aiReason, 'declined');

  two.close();
  const off = await s.call();
  one.socket.emit('staff:set-online', false);
  await until(async () => (await get(off.id)).status === 'AI_ACTIVE', 'offline goes to AI');

  one.socket.emit('staff:set-online', true);
  await until(() => one.seen.state.isOnline, 'online again');
  const closed = await s.call();
  assert.equal((await get(closed.id)).status, 'RINGING');
  one.close();
  await until(async () => (await get(closed.id)).status === 'AI_ACTIVE', 'closed page goes to AI');

  await prisma.shop.updateMany({ data: { ringSeconds: 1 } });
  await s.staffOnline('two@alpha.test');
  const silent = await s.call();
  await until(async () => (await get(silent.id)).aiReason === 'no_answer', 'ring time over');
});

test('accept and the ring timer at the same time never give two winners', async () => {
  const one = await s.staffOnline('one@alpha.test');
  for (let i = 0; i < 8; i += 1) {
    const c = await s.call();
    const [accepted] = await Promise.all([
      s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token }),
      (s.engine as unknown as { sendToAi(id: string, why: string): Promise<void> }).sendToAi(c.id, 'no_answer'),
    ]);
    const row = await get(c.id);
    assert.equal(accepted.status === 200, row.status === 'ANSWERED');
    assert.equal(row.aiReason === null, row.status === 'ANSWERED');
    await s.engine.finish(c.id, 'staff_hangup');
  }
});

test('the customer sees "AI" only when the AI is ready to talk', async () => {
  const c = await s.call();
  const page = customer(c);
  await until(() => page.seen.state?.phase === 'ai-joining', 'waiting for AI');
  assert.deepEqual(s.media.sent[0]!.metadata, { callId: c.id, callKey: agentCallKey(c.id) });
  assert.equal((await s.api('GET', `/api/agent/${c.id}/context`, { agent: c.id })).status, 200);
  assert.equal(page.seen.state.phase, 'ai-joining');
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  await until(() => page.seen.state.phase === 'ai', 'AI talking');
  assert.equal((await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id })).status, 200, 'asking twice is fine');
});

test('no AI in time, AI cannot be sent, or AI switched off: the message form opens', async () => {
  const slow = await s.call();
  const page = customer(slow);
  await until(() => page.seen.state?.phase === 'ended', 'gave up waiting');
  assert.equal(page.seen.state.offerForm, true);
  assert.equal((await s.api('POST', `/api/agent/${slow.id}/ready`, { agent: slow.id })).status, 409, 'late AI is sent away');

  s.media.failAgent = true;
  assert.equal((await s.call()).res.data.state.reason, 'ai_unavailable');
  await prisma.shop.updateMany({ data: { aiEnabled: false } });
  assert.equal((await s.call()).res.data.state.reason, 'ai_off');
  s.media.failRooms = true;
  const down = await s.call();
  assert.equal(down.res.data.state.reason, 'service_unavailable');
  assert.equal(down.res.data.token, null);
});

test('50 AI lines saved together all survive, in order, and repeats are ignored', async () => {
  const c = await aiCall();
  const base = Date.now();
  const line = (i: number) => ({ id: `l${i}`, role: i % 2 ? 'ai' : 'customer', text: `line ${i}`, spokenAt: new Date(base + i).toISOString() });
  await Promise.all(Array.from({ length: 50 }, (_, i) => s.api('POST', `/api/agent/${c.id}/transcript`, { agent: c.id, body: { lines: [line(i)] } })));
  await s.api('POST', `/api/agent/${c.id}/transcript`, { agent: c.id, body: { lines: [line(3), line(4)] } });
  const token = await s.login('one@alpha.test');
  const { data } = await s.api('GET', `/api/shop/calls/${c.id}`, { token });
  assert.deepEqual(data.call.transcript.map((l: { text: string }) => l.text), Array.from({ length: 50 }, (_, i) => `line ${i}`));
});

test('a late AI error does not turn a good call into a missed call', async () => {
  const c = await aiCall();
  await s.api('POST', `/api/calls/${c.id}/hangup`, { key: c.key });
  await s.api('POST', `/api/agent/${c.id}/failed`, { agent: c.id });
  const row = await get(c.id);
  assert.deepEqual([row.status, row.handledByAi, row.endReason], ['ENDED', true, 'customer_hangup']);
  // The last words may arrive just after hanging up.
  assert.equal((await s.api('POST', `/api/agent/${c.id}/transcript`, { agent: c.id, body: { lines: [{ id: 'z', role: 'ai', text: 'bye' }] } })).status, 200);
});

test('AI stops in the middle: the call ends honestly and the form opens', async () => {
  const c = await aiCall();
  const page = customer(c);
  await s.api('POST', `/api/agent/${c.id}/failed`, { agent: c.id });
  await until(() => page.seen.state?.phase === 'ended', 'ended');
  assert.deepEqual([page.seen.state.reason, page.seen.state.offerForm], ['ai_failed', true]);
  const sent = await s.api('POST', `/api/calls/${c.id}/message`, { key: c.key, body: { name: 'Test', phone: '90000 00000', message: 'Call me' } });
  assert.equal(sent.status, 200);
  await s.api('POST', `/api/calls/${c.id}/message`, { key: c.key, body: { name: 'Test', phone: '90000 00000', message: 'Call me after 5' } });
  const saved = await prisma.request.findMany();
  assert.deepEqual(saved.map((r) => [r.type, r.phone, r.message]), [['CALLBACK', '9000000000', 'Call me after 5']]);
});

test('AI order: prices and total from the database, one order per call, corrections replace it', async () => {
  await prisma.product.createMany({
    data: [
      { shopId: shops.alpha.id, name: 'Compact Study Desk', category: 'Office', priceInr: 7500, description: '' },
      { shopId: shops.alpha.id, name: '5-Tier Bookshelf', category: 'Storage', priceInr: 9200, description: '' },
      { shopId: shops.alpha.id, name: 'Solid Wood Shoe Rack', category: 'Storage', priceInr: 5400, description: '' },
      { shopId: shops.alpha.id, name: 'TV Unit', category: 'Living Room', priceInr: 14500, description: '', inStock: false },
    ],
  });
  const c = await aiCall();
  const post = (path: string, body: unknown) => s.api('POST', `/api/agent/${c.id}/${path}`, { agent: c.id, body });
  const items = [{ product: 'Compact Study Desk', quantity: 3 }, { product: 'bookshelf', quantity: 1 }, { product: 'shoe racks', quantity: 1 }];
  const checked = await post('check-order', { items });
  assert.equal(checked.data.totalInr, 37100);
  assert.deepEqual(checked.data.items.map((i: { lineTotalInr: number }) => i.lineTotalInr), [22500, 9200, 5400]);
  assert.equal(await prisma.request.count(), 0, 'checking saves nothing');

  assert.match((await post('check-order', { items: [{ product: 'tv unit', quantity: 1 }] })).data.problem, /Out of stock now: TV Unit/);
  assert.match((await post('check-order', { items: [{ product: 'granite slab', quantity: 1 }] })).data.problem, /does not list: granite slab/);

  const who = { name: 'Test Customer', phone: '౯౦౦౦౦౦౦౦౦౦' };
  const saved = await post('order', { ...who, items });
  assert.deepEqual([saved.status, saved.data.orderNumber, saved.data.totalInr], [200, 101, 37100]);
  // The same order twice at once, then a correction.
  await Promise.all([post('order', { ...who, items }), post('order', { ...who, items })]);
  const fixed = await post('order', { ...who, items: [{ product: 'Compact Study Desk', quantity: 2 }] });
  assert.deepEqual([fixed.data.orderNumber, fixed.data.totalInr], [101, 15000]);
  assert.equal((await post('order', { ...who, phone: '112334556789', items })).status, 400);
  const all = await prisma.request.findMany({ include: { items: true } });
  assert.deepEqual(all.map((r) => [r.type, r.stage, r.orderNo, r.phone, r.items.length]), [['ORDER', 'NEW', 101, '9000000000', 1]]);

  // The price in the order stays, also when the shop changes the product.
  await prisma.product.updateMany({ where: { name: 'Compact Study Desk' }, data: { priceInr: 1 } });
  assert.equal((await prisma.orderItem.findFirstOrThrow()).priceInr, 7500);
});

test('20 orders at the same moment get 20 different numbers, and each shop counts by itself', async () => {
  const calls = await Promise.all(Array.from({ length: 20 }, () => aiCall()));
  const results = await Promise.all(calls.map((c) => s.api('POST', `/api/agent/${c.id}/order`, { agent: c.id, body: { name: 'T', phone: '9000000000', items: [{ product: 'sofa', quantity: 1 }] } })));
  assert.deepEqual(results.map((r) => r.data.orderNumber).sort(), Array.from({ length: 20 }, (_, i) => 101 + i));
  const other = await aiCall('beta');
  assert.equal((await s.api('POST', `/api/agent/${other.id}/order`, { agent: other.id, body: { name: 'T', phone: '9000000000', items: [{ product: 'sofa', quantity: 1 }] } })).data.orderNumber, 101);
});

test('the first version of the agent still works until the new one is deployed', async () => {
  await prisma.product.create({ data: { shopId: shops.alpha.id, name: 'Shoe Rack', category: 'Storage', priceInr: 5400, description: '' } });
  const c = await aiCall();
  for (const item of ['alpha Teak Sofa', 'Shoe Rack']) {
    assert.equal((await s.api('POST', `/api/agent/${c.id}/order`, { agent: c.id, body: { name: 'T', phone: '9000000000', item, quantity: 1 } })).status, 200);
  }
  const [order] = await prisma.request.findMany({ include: { items: { orderBy: { position: 'asc' } } } });
  assert.deepEqual([order!.totalInr, order!.items.map((i) => i.name)], [47400, ['alpha Teak Sofa', 'Shoe Rack']]);
});

test('AI messages are saved once, and a bad phone number is explained', async () => {
  const c = await aiCall();
  const post = (path: string, body: unknown) => s.api('POST', `/api/agent/${c.id}/${path}`, { agent: c.id, body });
  for (let i = 0; i < 2; i += 1) assert.equal((await post('message', { name: 'T', phone: '9000000000', id: 'm1', message: 'Is walnut possible?' })).status, 200);
  assert.match((await post('message', { name: 'T', phone: '123', id: 'm2', message: 'x' })).data.error, /10-digit/);
  assert.equal(await prisma.request.count(), 1);
});

test('AI hears about stock', async () => {
  const c = await s.call();
  await prisma.product.updateMany({ data: { inStock: false } });
  assert.equal((await s.api('GET', `/api/agent/${c.id}/context`, { agent: c.id })).data.products[0].inStock, false);
});

test('AI gets only the facts of the shop that was called', async () => {
  for (const slug of ['alpha', 'beta'] as const) {
    const c = await s.call(slug);
    const context = await s.api('GET', `/api/agent/${c.id}/context`, { agent: c.id });
    assert.equal(context.data.products[0].priceInr, slug === 'alpha' ? 42000 : 99999);
    const found = await s.api('POST', `/api/agent/${c.id}/search`, { agent: c.id, body: { query: 'couch', original: 'సోఫా ఎంత', shopSlug: 'beta', shopId: shops.beta.id } });
    assert.deepEqual(found.data.products.map((p: { name: string }) => p.name), [`${slug} Teak Sofa`]);
  }
});

test('customer closes the page: staff stop ringing and no AI is sent to an empty room', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  const page = customer(c);
  s.media.join(c.room, customerIdentity(c.id));
  await until(() => page.seen.state && one.seen.state.ringing.length === 1, 'ringing');
  s.media.leave(c.room, customerIdentity(c.id));
  page.close();
  await until(() => one.seen.state.ringing.length === 0, 'ring stops');
  assert.deepEqual([(await get(c.id)).status, (await get(c.id)).endReason], ['MISSED', 'customer_left']);
  assert.equal(s.media.sent.length, 0);
});

test('customer refreshes: the call goes on and they can come back', async () => {
  const c = await aiCall();
  const page = customer(c);
  s.media.join(c.room, 'agent-x', true);
  await until(() => page.seen.state, 'connected');
  page.close();
  await wait(50);
  const again = customer(c);
  await until(() => again.seen.state?.phase === 'ai', 'state restored');
  const back = await s.api('POST', `/api/calls/${c.id}/resume`, { key: c.key });
  assert.equal(back.data.token, `token-for-${customerIdentity(c.id)}`);
  s.media.join(c.room, customerIdentity(c.id));
  await wait(300);
  assert.equal((await get(c.id)).status, 'AI_ACTIVE');
});

test('staff refresh: they are told about the call and can rejoin; if they never return, the customer goes on with the AI', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  const page = customer(c);
  s.media.join(c.room, customerIdentity(c.id));
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  one.close();
  await wait(60);
  const back = s.open({ role: 'staff', token: one.token });
  await until(() => back.seen.state?.activeCall?.id === c.id, 'active call shown again');
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/rejoin`, { token: one.token })).status, 200);
  back.close();
  await until(() => page.seen.state?.phase === 'ai-joining', 'customer goes to the AI');
  assert.equal(page.seen.state.again, true);
  assert.equal((await get(c.id)).aiReason, 'staff_lost');
});

test('a dropped live connection does not cut a call when the voice is still working', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  s.media.join(c.room, customerIdentity(c.id));
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  s.media.join(c.room, staffIdentity(shops.alpha.people.one));
  one.close();
  await wait(400);
  assert.equal((await get(c.id)).status, 'ANSWERED');
});

test('AI program crashes without a word: the next checks notice', async () => {
  await s.stop();
  s = await startServer({ monitorMs: 80 });
  const c = await s.call();
  s.media.join(c.room, customerIdentity(c.id));
  s.media.join(c.room, 'agent-x', true);
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  s.media.unreachable = true;
  await wait(250);
  assert.equal((await get(c.id)).status, 'AI_ACTIVE', 'LiveKit being unreachable does not end calls');
  s.media.unreachable = false;
  s.media.leave(c.room, 'agent-x');
  await until(async () => (await get(c.id)).endReason === 'ai_failed', 'noticed');
});

test('server restart: ringing goes on to AI, talking goes on, old calls close', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const talking = await s.call();
  s.media.join(talking.room, customerIdentity(talking.id));
  await s.api('POST', `/api/calls/${talking.id}/staff/accept`, { token: one.token });
  s.media.join(talking.room, staffIdentity(shops.alpha.people.one));
  await s.staffOnline('two@alpha.test');
  const ringing = await s.call();
  s.media.join(ringing.room, customerIdentity(ringing.id));
  const expired = await aiCall('beta');
  s.media.join(expired.room, customerIdentity(expired.id));
  s.media.join(expired.room, 'agent-x', true);
  await prisma.call.update({ where: { id: expired.id }, data: { maxEndsAt: new Date(Date.now() - 1000) } });
  await prisma.call.update({ where: { id: ringing.id }, data: { ringEndsAt: new Date(Date.now() - 1000) } });
  const media = s.media;
  await s.stop();

  s = await startServer({}, media);
  assert.equal(await s.engine.recover(), 3);
  await until(async () => (await get(ringing.id)).status === 'AI_ACTIVE', 'ringing call reached AI');
  await until(async () => (await get(expired.id)).endReason === 'time_limit', 'old call closed');
  assert.equal((await get(talking.id)).status, 'ANSWERED');
});

test('calls stop at the time limit', async () => {
  await s.stop();
  s = await startServer({ maxDurationSec: 1 });
  const c = await aiCall();
  await until(async () => (await get(c.id)).endReason === 'time_limit', 'time limit');
  assert.equal(s.media.rooms.has(c.room), false);
});

test('one busy shop cannot use up another shop\'s calls, and paused shops take none', async () => {
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { maxDailyCalls: 1 } });
  await s.call('alpha');
  assert.equal((await s.call('alpha')).res.status, 429);
  assert.equal((await s.call('beta')).res.status, 200);
  await prisma.shop.update({ where: { id: shops.beta.id }, data: { status: 'PAUSED' } });
  assert.equal((await s.call('beta')).res.status, 403);
  assert.equal((await s.call('nope')).res.status, 404);
});
