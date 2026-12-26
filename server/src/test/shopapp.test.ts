import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { checkPlace, distanceM } from '../attendance.js';
import { deleteOldCalls } from '../cleanup.js';
import { prisma } from '../db.js';
import { customerIdentity, ringKey } from '../engine.js';
import { nextOpen, shiftEnd, type WeeklyHours } from '../hours.js';
import { quote } from '../offers.js';
import { makeOrderPdf } from '../orderPdf.js';
import { resetData, startServer, until, wait } from './helpers.js';

let shops: Awaited<ReturnType<typeof resetData>>;
let s: Awaited<ReturnType<typeof startServer>>;
let admin: string;
beforeEach(async () => {
  shops = await resetData();
  s = await startServer();
  admin = await s.login('admin@alpha.test');
});
afterEach(() => s.stop());
after(() => prisma.$disconnect());

type Body = Record<string, unknown>;
const get = (id: string) => prisma.call.findUniqueOrThrow({ where: { id } });
const customer = (c: { id: string; key: string }) => s.open({ role: 'customer', callId: c.id, key: c.key });
const shopApi = (method: string, path: string, body?: unknown, token = admin) => s.api(method, `/api/shop${path}`, { token, body });
const agent = (id: string, path: string, body: Body = {}) => s.api('POST', `/api/agent/${id}/${path}`, { agent: id, body });
const alerts = (shopId = shops.alpha.id) => prisma.shop.update({ where: { id: shopId }, data: { telegramChatId: '-100', alertEmails: 'owner@shop.test' } });
async function aiCall(slug = 'alpha', extra: Body = {}) {
  const c = await s.call(slug, extra);
  assert.equal((await agent(c.id, 'ready')).status, 200);
  return c;
}
const who = { name: 'రవి <b>', phone: '9000000000' };
const SOFA = 'alpha Teak Sofa';
const order = (id: string, quantity: number, product = SOFA) => agent(id, 'order', { ...who, items: [{ product, quantity }] });
const product = () => prisma.product.findUniqueOrThrow({ where: { id: shops.alpha.productId } });
const count = (quantity: number, reason = 'corrected', token = admin) => shopApi('POST', `/products/${shops.alpha.productId}/stock`, { reason, quantity }, token);
const hang = (c: { id: string; key: string }) => s.api('POST', `/api/calls/${c.id}/hangup`, { key: c.key, body: {} });

// ---------- alerts and email ----------

test('AI order: alerts go out when the call ends, once, and Telegram has no customer details', async () => {
  await alerts();
  const c = await aiCall();
  assert.equal((await order(c.id, 1)).data.totalInr, 42000);
  assert.equal((await order(c.id, 2)).data.totalInr, 84000); // The customer changed their mind.
  await wait(100);
  assert.equal(s.outside.telegrams.length, 0);
  await hang(c);
  await until(() => s.outside.telegrams.length === 1 && s.outside.emails.length === 1, 'both alerts');
  const text = s.outside.telegrams[0]!.text;
  assert.match(text, /New order 101 at alpha shop\n₹84,000, 2 pieces\. Taken by the AI\.\nPlease call the customer/);
  assert.doesNotMatch(text, /9000000000|రవి/);
  assert.match(s.outside.emails[0]!.html, /రవి &lt;b&gt;/);
  assert.doesNotMatch(s.outside.emails[0]!.html, /9000000000|<b>/);
  await s.alerts.callEnded(c.id);
  await s.alerts.catchUp();
  await wait(100);
  assert.equal(s.outside.telegrams.length, 1);
});

test('email code: only the right code works, the email goes out after the call with the PDF, and again when confirmed', async () => {
  const c = await aiCall();
  const page = customer(c);
  const seen: Body[] = [];
  page.socket.on('call:email', (d: Body) => seen.push(d));
  await until(() => page.seen.state, 'page');
  await order(c.id, 1);
  assert.equal((await agent(c.id, 'email-box', { email: 'Ravi @Mail.test' })).data.ok, true);
  await until(() => seen.some((d) => d.ask === true && d.suggested === 'ravi@mail.test'), 'box opened');
  const call = (path: string, body: Body, key = c.key) => s.api('POST', `/api/calls/${c.id}/${path}`, { key, body });
  assert.equal((await call('email', { email: 'ravi@mail.test' }, 'x')).status, 403);
  assert.equal((await call('email', { email: 'not an email' })).status, 400);
  assert.deepEqual((await call('email', { email: 'Ravi@mail.test' })).data, { email: 'ravi@mail.test', verified: false, sent: true });
  assert.equal((await call('email', { email: 'ravi@mail.test' })).status, 429, 'not twice at once');
  const code = s.outside.codeFor('ravi@mail.test');
  assert.doesNotMatch(s.outside.emails[0]!.html, /Sofa|42,000/, 'the code email says nothing about the order');
  assert.doesNotMatch(JSON.stringify(await prisma.emailCheck.findMany()), new RegExp(code), 'the code itself is not saved');
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  assert.match((await call('email/verify', { code: wrong })).data.error, /4 more times/);
  assert.equal((await s.api('GET', `/api/agent/${c.id}/email-status`, { agent: c.id })).data.verified, false);
  assert.equal((await call('email/verify', { code: `${code.slice(0, 3)} ${code.slice(3)}` })).data.verified, true);
  assert.equal((await s.api('GET', `/api/agent/${c.id}/email-status`, { agent: c.id })).data.verified, true);
  await wait(80);
  assert.equal(s.outside.emails.length, 1, 'the order may still change during the call');
  await hang(c);
  const received = await until(() => s.outside.emails.find((e) => /We received your order 101/.test(e.subject)), 'order email');
  assert.equal(received.attachment!.name, 'Order-101-alpha.pdf');
  assert.equal(received.attachment!.content.subarray(0, 5).toString(), '%PDF-');
  assert.match(received.html, /not a confirmation yet/);
  const id = (await prisma.request.findFirstOrThrow({ where: { callId: c.id } })).id;
  await shopApi('PATCH', `/requests/${id}`, { stage: 'CALLED' });
  await shopApi('PATCH', `/requests/${id}`, { stage: 'CONFIRMED' });
  await until(() => s.outside.emails.some((e) => /order 101 is confirmed/.test(e.subject)), 'confirmed email');
  await shopApi('PATCH', `/requests/${id}`, { stage: 'CANCELLED' });
  const cancelled = await until(() => s.outside.emails.find((e) => /order 101 is cancelled/.test(e.subject)), 'cancelled email');
  assert.equal(cancelled.attachment, undefined);
  assert.equal(s.outside.emails.length, 4);
  await until(async () => (await shopApi('GET', '/requests?status=DONE')).data.requests[0].email.state === 'sent', 'state shown');
});

test('email code: five wrong tries stop it, and too many guesses at once are all counted', async () => {
  const c = await aiCall();
  await s.api('POST', `/api/calls/${c.id}/email`, { key: c.key, body: { email: 'a@b.test' } });
  const code = s.outside.codeFor('a@b.test');
  const guesses = Array.from({ length: 30 }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'));
  await Promise.all(guesses.map((g) => s.api('POST', `/api/calls/${c.id}/email/verify`, { key: c.key, body: { code: g } })));
  assert.equal((await prisma.emailCheck.findUniqueOrThrow({ where: { callId: c.id } })).tries, 5);
  assert.equal((await s.api('POST', `/api/calls/${c.id}/email/verify`, { key: c.key, body: { code } })).status, 400);
});

test('email code: limits for one call and one address; a mail outage never breaks the order', async () => {
  const back = (id: string) => prisma.emailCheck.update({ where: { callId: id }, data: { lastSentAt: new Date(Date.now() - 60_000) } });
  const send = (c: { id: string; key: string }, email = 'v@mail.test') => s.api('POST', `/api/calls/${c.id}/email`, { key: c.key, body: { email } });
  const a = await aiCall();
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await send(a)).status, 200);
    await back(a.id);
  }
  assert.equal((await send(a)).status, 429);
  const b = await aiCall('beta');
  await send(b);
  await back(b.id);
  await send(b);
  await back(b.id);
  assert.match((await send(b)).data.error, /today/, 'six codes a day for one address');
  s.outside.emailDown = true;
  const d = await aiCall();
  await order(d.id, 1);
  assert.equal((await send(d, 'other@mail.test')).status, 502);
  assert.equal(await prisma.request.count({ where: { callId: d.id } }), 1);
});

test('staff order with email: code by the page or by the link after the call; the order is saved in any case', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const c = await s.call();
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: one.token });
  const body = { ...who, confirmed: true, email: 'late@mail.test', items: [{ name: SOFA, quantity: 1, priceInr: 41000 }] };
  const saved = await shopApi('PUT', `/calls/${c.id}/order`, body, one.token);
  assert.deepEqual([saved.data.orderNo, saved.data.email, saved.data.customerSeesPage], [101, { email: 'late@mail.test', verified: false, sent: true }, false]);
  assert.deepEqual((await shopApi('GET', '/requests')).data.requests[0].email, { address: 'late@mail.test', verified: false, state: 'none' });
  const token = /confirm-email#([\w.-]+)"/.exec(s.outside.emails[0]!.html)![1]!;
  assert.equal((await s.api('POST', '/api/public/confirm-email', { body: { token: `${token}x` } })).status, 400);
  assert.equal((await s.api('POST', '/api/public/confirm-email', { body: { token } })).data.shopName, 'alpha shop');
  await until(() => s.outside.emails.some((e) => e.to === 'late@mail.test' && /is confirmed/.test(e.subject)), 'order email');
  // Editing sends the new details once. Saving the same again sends nothing.
  await shopApi('PUT', `/calls/${c.id}/order`, { ...body, items: [{ name: SOFA, quantity: 2, priceInr: 41000 }] }, one.token);
  await until(() => s.outside.emails.length === 3, 'new details');
  await shopApi('PUT', `/calls/${c.id}/order`, { ...body, items: [{ name: SOFA, quantity: 2, priceInr: 41000 }] }, one.token);
  await wait(120);
  assert.equal(s.outside.emails.length, 3);
});

test('missed calls and messages: one alert, not two; an accidental tap gives none', async () => {
  await alerts();
  const waiting = () => prisma.notice.findMany({ where: { status: 'WAITING' }, orderBy: { key: 'asc' } });
  const tap = await s.call();
  await hang(tap);
  await wait(80);
  assert.equal((await waiting()).length, 0);
  const c = await s.call();
  await prisma.call.update({ where: { id: c.id }, data: { createdAt: new Date(Date.now() - 30_000) } });
  await hang(c);
  await until(async () => (await waiting()).length === 2, 'missed alerts wait');
  await s.api('POST', `/api/calls/${c.id}/message`, { key: c.key, body: { ...who, message: 'Call me' } });
  await until(() => s.outside.telegrams.length === 1, 'message alert');
  assert.match(s.outside.telegrams[0]!.text, /New message/);
  assert.equal(await prisma.notice.count({ where: { key: { startsWith: 'missed:' } } }), 0, 'no missed-call alert after a message');
});

test('a service that is down is tried again, and a wrong address stops', async () => {
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { telegramChatId: '-1', alertEmails: 'wrong@shop.test' } });
  s.outside.telegramDown = true;
  const c = await aiCall();
  await order(c.id, 1);
  await hang(c);
  const row = (channel: string) => prisma.notice.findFirst({ where: { channel } });
  await until(async () => (await row('telegram'))?.problem && (await row('email'))?.status === 'FAILED', 'tried');
  assert.equal((await row('telegram'))!.status, 'WAITING');
  assert.ok((await row('telegram'))!.sendAt.getTime() > Date.now() + 30_000);
  s.outside.telegramDown = false;
  await prisma.notice.updateMany({ where: { channel: 'telegram' }, data: { sendAt: new Date() } });
  s.jobs.soon();
  await until(() => s.outside.telegrams.length === 1, 'sent later');
  assert.equal((await row('telegram'))!.body, '', 'the text is removed after sending');
  assert.equal((await shopApi('GET', '/alerts')).data.lastProblem.channel, 'email');
});

test('Telegram group: joined only with this shop\'s own code, by the admin', async () => {
  const link = await shopApi('POST', '/telegram/link');
  const code = /^https:\/\/t\.me\/dhwani_test_bot\?startgroup=(\w+)$/.exec(link.data.url)![1]!;
  assert.equal((await shopApi('POST', '/telegram/check')).status, 404);
  s.outside.groups.set(code, { id: '-55', name: 'Shop group' });
  assert.equal((await shopApi('POST', '/telegram/check')).data.name, 'Shop group');
  assert.equal((await s.api('POST', '/api/shop/telegram/check', { token: await s.login('admin@beta.test') })).status, 404);
  assert.equal((await s.api('POST', '/api/shop/telegram/link', { token: await s.login('one@alpha.test') })).status, 403);
  const settings = (await shopApi('GET', '/settings')).data.shop;
  assert.equal(settings.telegramChatName, 'Shop group');
  assert.equal(settings.telegramChatId, undefined);
});

// ---------- calls ----------

test('a call from a product page: staff and AI see the product; a product of another shop is ignored', async () => {
  const pub = await s.api('GET', `/api/public/shops/alpha?product=${shops.alpha.productId}`);
  assert.deepEqual([pub.data.product.name, pub.data.product.priceInr, pub.data.shop.emailOn], [SOFA, 42000, true]);
  assert.equal((await s.api('GET', `/api/public/shops/alpha?product=${shops.beta.productId}`)).data.product, null);
  const one = await s.staffOnline('one@alpha.test');
  await s.call('alpha', { productId: shops.alpha.productId });
  await until(() => one.seen.state.ringing[0]?.productName === SOFA, 'shown');
  const b = await aiCall('beta', { productId: shops.beta.productId });
  assert.equal((await s.api('GET', `/api/agent/${b.id}/context`, { agent: b.id })).data.askedAbout.name, 'beta Teak Sofa');
  const wrong = await s.call('beta', { productId: shops.alpha.productId });
  assert.equal((await get(wrong.id)).productName, null);
});

test('a person joins an AI call: one winner, the AI leaves, and nothing the customer says later is saved', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const two = await s.staffOnline('two@alpha.test');
  one.socket.emit('staff:set-online', false);
  two.socket.emit('staff:set-online', false);
  await until(() => !one.seen.state.isOnline && !two.seen.state.isOnline, 'offline');
  const c = await aiCall();
  const page = customer(c);
  s.media.join(c.room, customerIdentity(c.id));
  s.media.join(c.room, 'agent-1', true);
  await agent(c.id, 'transcript', { lines: [{ id: 'a', role: 'customer', text: 'Hello' }] });
  assert.equal((await shopApi('GET', '/live-ai')).data.calls[0].transcript[0].text, 'Hello');
  assert.equal((await s.api('GET', '/api/shop/live-ai', { token: await s.login('admin@beta.test') })).data.calls.length, 0);
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/take-over`, { token: await s.login('one@beta.test') })).status, 409);
  const results = await Promise.all([one, two, one, two].map((p) => s.api('POST', `/api/calls/${c.id}/staff/take-over`, { token: p.token })));
  const winner = (await get(c.id)).answeredById;
  results.forEach((r, i) => assert.equal(r.status === 200, winner === shops.alpha.people[i % 2 ? 'two' : 'one']));
  await until(() => page.seen.state?.phase === 'staff', 'customer sees a person');
  const later = new Date(Date.now() + 1000).toISOString();
  await agent(c.id, 'transcript', { lines: [{ id: 'b', role: 'customer', text: 'secret for staff', spokenAt: later }, { id: 'c', role: 'ai', text: 'Goodbye', spokenAt: later }] });
  assert.deepEqual((await prisma.transcriptLine.findMany({ orderBy: { spokenAt: 'asc' } })).map((l) => l.text), ['Hello', 'Goodbye']);
  assert.equal((await order(c.id, 1)).status, 403, 'the AI can do nothing more');
  await until(() => !s.media.rooms.get(c.room)!.has('agent-1'), 'a stuck AI is taken out');
  assert.equal((await get(c.id)).status, 'ANSWERED');
  await until(() => two.seen.state && one.seen.state, 'state');
  const mine = winner === shops.alpha.people.one ? one : two;
  await until(() => mine.seen.state.activeCall?.tookOver === true, 'shown to the winner');
});

test('a dropped staff call rings the others, then the AI goes on; the customer never leaves', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const two = await s.staffOnline('two@alpha.test');
  const c = await s.call();
  const page = customer(c);
  s.media.join(c.room, customerIdentity(c.id));
  await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token });
  await until(() => page.seen.state?.phase === 'staff', 'talking');
  one.close(); // Their phone lost the internet: no page and no voice.
  await until(() => page.seen.state.phase === 'ringing' && page.seen.state.again, 'customer sees reconnecting');
  await until(() => two.seen.state.ringing[0]?.again === true, 'the other one rings');
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/rejoin`, { token: one.token })).status, 409);
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: two.token })).status, 200);
  await until(() => page.seen.state.phase === 'staff', 'talking again');
  two.close();
  await until(() => page.seen.state.phase === 'ai-joining', 'then the AI');
  assert.equal((await agent(c.id, 'ready')).status, 200);
  await until(() => page.seen.state.phase === 'ai', 'AI talks');
  const steps = page.seen.all.map((v) => v.step);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'the page never goes back to old news');
  assert.ok(s.media.rooms.get(c.room)!.has(customerIdentity(c.id)));
});

test('AI stops: a new one reads the saved words and goes on; the second time the form opens', async () => {
  const c = await aiCall();
  const page = customer(c);
  await agent(c.id, 'transcript', { lines: [{ id: 'a', role: 'customer', text: 'I want a sofa' }] });
  await agent(c.id, 'failed');
  await until(() => page.seen.state?.phase === 'ai-joining' && page.seen.state.again, 'one moment');
  assert.equal(s.media.sent.length, 2);
  const context = (await s.api('GET', `/api/agent/${c.id}/context`, { agent: c.id })).data;
  assert.deepEqual([context.again, context.earlier], [true, [{ role: 'customer', text: 'I want a sofa' }]]);
  await agent(c.id, 'ready');
  await until(() => page.seen.state.phase === 'ai', 'goes on');
  await agent(c.id, 'failed');
  await until(() => page.seen.state.phase === 'ended', 'ended');
  assert.deepEqual([page.seen.state.reason, page.seen.state.offerForm], ['ai_failed', true]);
  assert.deepEqual([(await get(c.id)).status, (await get(c.id)).handledByAi], ['ENDED', true]);
});

const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
test('closed dashboard: the phone is notified until someone answers; a dead phone does not keep the customer waiting', async () => {
  const one = await s.staffOnline('one@alpha.test');
  assert.equal((await s.api('POST', '/api/shop/devices', { token: one.token, body: { ...device, endpoint: 'https://127.0.0.1/x' } })).status, 400);
  assert.equal((await s.api('POST', '/api/shop/devices', { token: one.token, body: device })).status, 200);
  one.close();
  await wait(220);
  const silent = await s.call();
  assert.equal(silent.res.data.state.phase, 'ringing');
  await until(async () => (await get(silent.id)).status === 'AI_ACTIVE', 'no sign from the phone, so AI');
  assert.equal((await get(silent.id)).aiReason, 'offline');
  const before = s.outside.pushes.length;
  assert.ok(before >= 2);
  const c = await s.call();
  await until(() => s.outside.pushes.length > before, 'notified');
  const push = s.outside.pushes.at(-1)!.payload;
  assert.deepEqual([push.callId, push.key], [c.id, ringKey(c.id)]);
  assert.equal((await s.api('POST', '/api/public/ring-arrived', { body: { callId: c.id, key: 'wrong' } })).status, 200);
  await s.api('POST', '/api/public/ring-arrived', { body: { callId: c.id, key: push.key } });
  await wait(400);
  assert.equal((await get(c.id)).status, 'RINGING', 'the phone rings, so we wait');
  assert.equal((await s.api('POST', `/api/calls/${c.id}/staff/accept`, { token: one.token })).status, 200);
  const sent = s.outside.pushes.length;
  await wait(200);
  assert.equal(s.outside.pushes.length, sent, 'no more notifications');
  await s.api('POST', `/api/calls/${c.id}/staff/end`, { token: one.token });
  s.outside.goneDevices.add(device.endpoint);
  await s.call();
  await until(async () => (await prisma.device.count()) === 0, 'a phone that said no is forgotten');
});

test('three calls that nobody touches: the person goes offline and is told', async () => {
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { ringSeconds: 0 } });
  const one = await s.staffOnline('one@alpha.test');
  const notices: string[] = [];
  one.socket.on('staff:notice', (n: { text: string }) => notices.push(n.text));
  for (let i = 0; i < 3; i += 1) {
    const c = await s.call();
    await until(async () => (await get(c.id)).status === 'AI_ACTIVE', 'to AI');
    await hang(c);
  }
  await until(() => !one.seen.state.isOnline && notices.length === 1, 'offline');
});

// ---------- attendance ----------

const HERE = { lat: 17.385, lng: 78.4867, accuracy: 10 };
const metres = (m: number, accuracy = 10) => ({ lat: HERE.lat + m / 111_195, lng: HERE.lng, accuracy });
test('distance rules', () => {
  const shop = { ...HERE, radiusM: 100 };
  assert.ok(Math.abs(distanceM(HERE, metres(100)) - 100) < 1);
  assert.deepEqual(checkPlace(shop, metres(99)), { distance: 99, flag: 'none' });
  assert.equal(checkPlace(shop, metres(120, 40)).flag, 'near_edge');
  assert.throws(() => checkPlace(shop, metres(120, 5)), /120 m from the shop/);
  assert.throws(() => checkPlace(shop, metres(170, 90)), /170 m/);
  assert.throws(() => checkPlace(shop, metres(20, 500)), /near the door/);
  assert.throws(() => checkPlace(shop, metres(5000, 500)), /5\.0 km/);
});

test('attendance decides who rings: punch in, break, back, punch out', async () => {
  const one = await s.staffOnline('one@alpha.test');
  const two = await s.staffOnline('two@alpha.test');
  assert.equal((await shopApi('PUT', '/attendance-switch', { on: true })).status, 409, 'the shop position comes first');
  assert.equal((await shopApi('PUT', '/place', { ...HERE, accuracy: 300 })).status, 400);
  await shopApi('PUT', '/place', HERE);
  assert.equal((await shopApi('PUT', '/attendance-switch', { on: true }, one.token)).status, 403);
  await shopApi('PATCH', `/team/${shops.alpha.people.two}`, { outsideOk: true });
  await shopApi('PUT', '/attendance-switch', { on: true });
  await until(() => !one.seen.state.isOnline && two.seen.state.isOnline, 'only the one allowed outside stays online');
  const reply = await new Promise<{ ok: boolean; error?: string }>((resolve) => one.socket.emit('staff:set-online', true, resolve));
  assert.deepEqual(reply, { ok: false, error: 'Punch in first. Then calls can ring for you.' });
  const punch = (path: string, body?: Body) => shopApi('POST', `/attendance/${path}`, body, one.token);
  assert.equal((await punch('in', metres(400))).status, 403);
  const both = await Promise.all([punch('in', metres(30)), punch('in', metres(30))]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'two taps give one record');
  await until(() => one.seen.state.isOnline, 'can ring');
  const row = await prisma.attendance.findFirstOrThrow();
  assert.deepEqual([row.distanceM, row.flag], [30, 'none']);
  assert.doesNotMatch(JSON.stringify(row), /17\.38|78\.48/, 'the place is not saved');
  await punch('break');
  await until(() => !one.seen.state.isOnline, 'does not ring on a break');
  const c = await s.call();
  assert.deepEqual((await get(c.id)).targetStaffIds, [shops.alpha.people.two]);
  assert.equal((await punch('back', metres(900))).status, 403);
  assert.equal((await punch('back', metres(10))).status, 200);
  await until(() => one.seen.state.isOnline, 'back');
  assert.equal((await punch('out', { place: metres(900) })).status, 200);
  await until(() => !one.seen.state.isOnline, 'gone');
  assert.equal((await prisma.attendance.findFirstOrThrow()).flag, 'out_away');
  assert.equal((await punch('out')).status, 409);
});

test('attendance ends by itself at closing time, but never in the middle of a call; corrections keep the old times', async () => {
  const day = { open: '10:00', close: '20:00' };
  const weeklyHours = { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { attendanceOn: true, lat: HERE.lat, lng: HERE.lng, weeklyHours } });
  const token = await s.login('one@alpha.test');
  assert.equal((await shopApi('POST', '/attendance/approve', { userId: shops.alpha.people.one })).status, 200);
  assert.equal((await shopApi('POST', '/attendance/approve', { userId: shops.beta.people.one })).status, 404);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const start = new Date(`${yesterday}T06:00:00Z`); // 11:30 in India
  const { id } = await prisma.attendance.findFirstOrThrow();
  await prisma.attendance.update({ where: { id }, data: { punchInAt: start } });
  await prisma.call.create({ data: { shopId: shops.alpha.id, roomName: 'busy', status: 'ANSWERED', answeredById: shops.alpha.people.one } });
  await s.jobs.run();
  assert.equal((await prisma.attendance.findFirstOrThrow()).state, 'WORKING');
  await prisma.call.deleteMany();
  await s.jobs.run();
  const row = await prisma.attendance.findFirstOrThrow();
  assert.deepEqual([row.state, row.punchOutAt?.toISOString()], ['FINISHED', `${yesterday}T14:30:00.000Z`]);
  const fix = { punchInAt: start, punchOutAt: `${yesterday}T12:00:00Z`, reason: 'Left early' };
  assert.equal((await shopApi('PATCH', `/attendance/${id}`, fix, token)).status, 403);
  assert.equal((await shopApi('PATCH', `/attendance/${id}`, { ...fix, reason: '' })).status, 400);
  assert.equal((await shopApi('PATCH', `/attendance/${id}`, fix)).status, 200);
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(start);
  const rows = (await shopApi('GET', `/attendance?month=${month}`)).data.rows;
  assert.deepEqual([rows[0].flag, rows[0].fixes[0].oldOut, rows[0].fixes[0].reason], ['corrected', `${yesterday}T14:30:00.000Z`, 'Left early']);
  assert.equal((await shopApi('GET', `/attendance?month=${month}`, undefined, await s.login('two@alpha.test'))).data.rows.length, 0);
});

test('opening and closing times', () => {
  const day = { open: '10:00', close: '20:00' };
  const hours: WeeklyHours = { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: null };
  const at = (iso: string) => new Date(iso);
  assert.equal(nextOpen(hours, 'Asia/Kolkata', at('2026-12-26T16:00:00Z')).toISOString(), '2026-12-28T04:30:00.000Z', 'Saturday night to Monday 10:00');
  assert.equal(nextOpen(hours, 'Asia/Kolkata', at('2026-12-26T06:01:02Z')).toISOString(), '2026-12-26T06:01:02.000Z');
  assert.equal(shiftEnd(hours, 'Asia/Kolkata', at('2026-12-26T05:00:00Z')).toISOString(), '2026-12-26T14:30:00.000Z');
  assert.equal(shiftEnd(hours, 'Asia/Kolkata', at('2026-12-26T19:30:00Z')).toISOString(), '2026-12-27T09:30:00.000Z', 'closed day: after 14 hours');
});

// ---------- stock, offers, orders ----------

test('the last sofa: two people confirm at once, one wins; cancel gives it back; delivery takes it out', async () => {
  await count(1);
  const ids: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const c = await aiCall();
    await order(c.id, 1);
    await hang(c);
    ids.push((await prisma.request.findFirstOrThrow({ where: { callId: c.id } })).id);
  }
  const step = (id: string, stage: string) => shopApi('PATCH', `/requests/${id}`, { stage });
  const results = await Promise.all(ids.map((id) => step(id, 'CONFIRMED')));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.match(results.find((r) => r.status === 409)!.data.error, /alpha Teak Sofa \(0 free, 1 needed\)/);
  assert.deepEqual([(await product()).stock, (await product()).held], [1, 1]);
  const [won, lost] = results[0]!.status === 200 ? ids : [ids[1]!, ids[0]!];
  assert.equal((await count(0)).status, 409, 'kept for an order');
  assert.equal((await shopApi('DELETE', `/products/${shops.alpha.productId}`)).status, 409);
  const callId = (await prisma.request.findUniqueOrThrow({ where: { id: won } })).callId;
  assert.equal((await shopApi('DELETE', `/calls/${callId}`)).status, 409);
  await step(won!, 'CANCELLED');
  assert.deepEqual([(await product()).stock, (await product()).held], [1, 0]);
  assert.equal((await step(lost!, 'CONFIRMED')).status, 200);
  await step(lost!, 'DELIVERED');
  assert.deepEqual([(await product()).stock, (await product()).held], [0, 0]);
  await step(lost!, 'CONFIRMED'); // A mistake is put right.
  assert.deepEqual([(await product()).stock, (await product()).held], [1, 1]);
  const history = (await shopApi('GET', `/products/${shops.alpha.productId}/stock`)).data.changes;
  assert.deepEqual(history.map((h: Body) => [h.reason, h.change, h.stockAfter]), [['returned', 1, 1], ['sold', -1, 0], ['corrected', 1, 1]]);
  assert.equal(history[0].byName, 'admin alpha');
});

test('many changes at the same moment never lose a piece, and the database itself refuses less than zero', async () => {
  await count(10);
  const token = await s.login('one@alpha.test');
  const results = await Promise.all(Array.from({ length: 20 }, () => count(1, 'damaged', token)));
  assert.equal(results.filter((r) => r.status === 200).length, 10);
  assert.equal((await product()).stock, 0);
  await assert.rejects(prisma.product.update({ where: { id: shops.alpha.productId }, data: { held: 1 } }));
  assert.equal((await s.api('POST', `/api/shop/products/${shops.alpha.productId}/stock`, { token: await s.login('admin@beta.test'), body: { reason: 'corrected', quantity: 9 } })).status, 404);
});

test('an order for several items is confirmed completely or not at all, and an edited order keeps the right stock', async () => {
  const lamp = (await shopApi('POST', '/products', { name: 'Lamp', category: 'Light', priceInr: 500 })).data.product.id;
  await count(5);
  await shopApi('POST', `/products/${lamp}/stock`, { reason: 'corrected', quantity: 1 });
  const c = await aiCall();
  await hang(c);
  const save = (sofas: number, lamps: number, confirmed = true) => shopApi('PUT', `/calls/${c.id}/order`, { ...who, confirmed, items: [{ name: 'alpha teak sofa', quantity: sofas, priceInr: 42000 }, { name: 'Lamp', quantity: lamps, priceInr: 500 }, { name: 'Pillow', quantity: 3, priceInr: 90 }] });
  assert.equal((await save(2, 2)).status, 409);
  assert.equal(await prisma.request.count(), 0);
  assert.equal((await product()).held, 0);
  assert.equal((await save(2, 1)).status, 200);
  assert.equal((await product()).held, 2);
  assert.equal((await save(5, 1)).status, 200);
  assert.equal((await product()).held, 5);
  assert.equal((await save(6, 1)).status, 409);
  assert.equal((await product()).held, 5, 'the old order is untouched');
  assert.equal((await prisma.orderItem.count()), 3);
});

test('offers start and end on time, the best one wins, and they are never added together', async () => {
  const base = { priceInr: 1000, stock: null, held: 0, inStock: true, checkedAt: null };
  const t = (iso: string) => new Date(iso);
  const offer = { type: 'PERCENT_OFF' as const, value: 10, minQty: 1, startsAt: t('2026-12-30T18:30:00Z'), endsAt: t('2026-12-31T18:30:00Z') };
  const price = (now: string, qty = 1, offers = [offer] as Parameters<typeof quote>[1]) => quote(base, offers, qty, 'Asia/Kolkata', t(now)).priceInr;
  assert.equal(price('2026-12-30T18:29:59Z'), 1000);
  assert.equal(price('2026-12-30T18:30:00Z'), 900);
  assert.equal(price('2026-12-31T18:29:59Z'), 900);
  assert.equal(price('2026-12-31T18:30:00Z'), 1000);
  assert.match(quote(base, [offer], 1, 'Asia/Kolkata', t('2026-12-31T10:00:00Z')).offerText!, /₹900 each, until 31 December/);
  const both = [offer, { ...offer, type: 'FIXED_PRICE' as const, value: 850, minQty: 3 }];
  assert.deepEqual([price('2026-12-31T10:00:00Z', 2, both), price('2026-12-31T10:00:00Z', 3, both)], [900, 850]);
});

test('the AI gets the same offer price and stock as the dashboard', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const add = (offer: Body) => shopApi('POST', '/offers', { productId: shops.alpha.productId, offer: { from: today, until: today, ...offer } });
  assert.equal((await add({ type: 'FIXED_PRICE', value: 50000 })).status, 400);
  assert.equal((await add({ type: 'PERCENT_OFF', value: 95 })).status, 400);
  assert.equal((await add({ type: 'FIXED_PRICE', value: 38000, minQty: 2 })).status, 201);
  await count(3);
  const c = await aiCall();
  const fact = (await s.api('GET', `/api/agent/${c.id}/context`, { agent: c.id })).data.products[0];
  assert.deepEqual([fact.priceInr, fact.freeStock, fact.inStock], [42000, 3, true]);
  assert.match(fact.offers[0], /₹38,000 each for 2 or more/);
  const check = (n: number) => agent(c.id, 'check-order', { items: [{ product: 'sofa', quantity: n }] });
  assert.equal((await check(1)).data.totalInr, 42000);
  assert.equal((await check(2)).data.totalInr, 76000);
  assert.match((await check(5)).data.notes[0], /only 3 free now, not 5/);
  assert.equal((await check(2)).data.items[0].productId, undefined);
  await prisma.product.update({ where: { id: shops.alpha.productId }, data: { checkedAt: new Date(Date.now() - 8 * 86_400_000) } });
  assert.match((await check(1)).data.notes[0], /not counted lately/);
  await order(c.id, 2);
  await prisma.offer.deleteMany();
  assert.equal((await prisma.request.findFirstOrThrow()).totalInr, 76000, 'the promised price stays');
  await count(0);
  assert.match((await check(1)).data.problem, /Out of stock/);
});

test('a bulk order alerts at once, during the call, and not a second time after it', async () => {
  await alerts();
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { bulkQuantity: 20 } });
  const c = await aiCall();
  await order(c.id, 50);
  await until(() => s.outside.telegrams.length === 1, 'at once');
  assert.match(s.outside.telegrams[0]!.text, /Bulk order 101.*\n₹21,00,000, 50 pieces/);
  assert.equal((await get(c.id)).status, 'AI_ACTIVE');
  await hang(c);
  await wait(150);
  assert.equal(s.outside.telegrams.length, 1);
});

test('files: stock with products, offers, answers, and orders out', async () => {
  const staff = await s.login('one@alpha.test');
  const row = (name: string, stock?: number) => ({ name, category: 'X', priceInr: 100, ...(stock === undefined ? {} : { stock }) });
  assert.deepEqual((await shopApi('POST', '/products/import', { rows: [row('Lamp', 4), row('Mat')] })).data, { added: 2, updated: 0, problems: [] });
  const list = (await shopApi('GET', '/products')).data.products;
  assert.deepEqual(['Lamp', 'Mat'].map((n) => list.find((p: Body) => p.name === n).free), [4, null]);
  const offers = { rows: [{ product: 'lamp', offer: { type: 'PERCENT_OFF', value: 20, from: '2026-01-01', until: '2036-01-01' } }, { product: 'Ghost', offer: { type: 'PERCENT_OFF', value: 20, from: '2026-01-01', until: '2036-01-01' } }] };
  assert.deepEqual((await shopApi('POST', '/offers/import', offers)).data, { added: 1, updated: 0, problems: ['Ghost: this product is not in your list.'] });
  assert.equal((await shopApi('POST', '/offers/import', offers)).data.added, 0);
  assert.equal((await shopApi('GET', '/products')).data.products.find((p: Body) => p.name === 'Lamp').offers[0].priceInr, 80);
  assert.deepEqual((await shopApi('POST', '/answers/import', { rows: [{ question: 'do you DELIVER', answer: 'Yes' }, { question: 'EMI?', answer: 'No' }] })).data, { added: 1, updated: 1, problems: [] });
  const c = await aiCall();
  await order(c.id, 1);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const out = await shopApi('GET', `/orders/export?from=${today}&until=${today}`);
  assert.deepEqual([out.data.orders.length, out.data.orders[0].orderNo, out.data.orders[0].items[0].name], [1, 101, SOFA]);
  for (const [method, path] of [['GET', `/orders/export?from=${today}&until=${today}`], ['POST', '/offers/import'], ['POST', '/answers/import'], ['POST', '/offers']] as const) {
    assert.equal((await shopApi(method, path, method === 'POST' ? {} : undefined, staff)).status, 403, path);
  }
});

// ---------- tickets, reminders, Today ----------

test('tickets: a number at once, one owner, only a person can solve it with a note', async () => {
  const c = await aiCall();
  const body = { ...who, id: 't1', problem: 'The sofa leg is broken' };
  const [a, b] = await Promise.all([agent(c.id, 'ticket', body), agent(c.id, 'ticket', body)]);
  assert.deepEqual([a.data.ticketNumber, b.data.ticketNumber], [1001, 1001], 'a retry gives the same ticket');
  await agent(c.id, 'failed');
  assert.equal(await prisma.ticket.count(), 1, 'still there after the AI stops');
  const form = await s.call();
  await s.api('POST', `/api/calls/${form.id}/hangup`, { key: form.key, body: { wantsMessage: true } });
  assert.equal((await s.api('POST', `/api/calls/${form.id}/message`, { key: form.key, body: { ...who, message: 'Fan makes noise', kind: 'problem' } })).data.ticketNumber, 1002);
  assert.equal(await prisma.request.count(), 0);
  const id = (await shopApi('GET', '/tickets')).data.tickets[0].id;
  const one = await s.login('one@alpha.test');
  const two = await s.login('two@alpha.test');
  const step = (token: string, name: string, note?: string) => shopApi('PATCH', `/tickets/${id}`, { step: name, note }, token);
  assert.deepEqual((await Promise.all([step(one, 'claim'), step(two, 'claim')])).map((r) => r.status).sort(), [200, 409]);
  assert.equal((await step(one, 'solve')).status, 400);
  assert.equal((await step(one, 'solve', 'New leg fitted')).status, 200);
  assert.equal((await shopApi('PATCH', `/tickets/${id}`, { step: 'reopen' }, await s.login('admin@beta.test'))).status, 404);
  assert.equal((await shopApi('GET', '/tickets?show=solved')).data.tickets[0].solvedNote, 'New leg fitted');
  assert.equal((await shopApi('POST', '/tickets', { id: 'abcdefgh1', name: 'X', phone: '9000000000', problem: 'Paint' }, one)).data.number, 1003);
});

test('reminders: first the group, then the owner, only while the shop is open, and never for handled work', async () => {
  await alerts();
  const c = await aiCall();
  await agent(c.id, 'message', { ...who, id: 'm', message: 'Call me' });
  await until(() => s.outside.telegrams.length === 1 && s.outside.emails.length === 1, 'first alert');
  const past = () => prisma.request.updateMany({ data: { remindAt: new Date(Date.now() - 1000) } });
  await past();
  await s.jobs.run();
  await until(() => s.outside.telegrams.length === 2, 'group reminded');
  assert.equal(s.outside.emails.length, 1);
  await past();
  await s.jobs.run();
  await until(() => s.outside.emails.length === 2, 'owner told');
  assert.equal((await prisma.request.findFirstOrThrow()).remindAt, null, 'no third one');
  // A closed shop: the reminder waits.
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { weeklyHours: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } } });
  const day = { open: '00:00', close: '00:01' };
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { weeklyHours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day } } });
  await prisma.request.updateMany({ data: { reminders: 0 } });
  await past();
  const sent = s.outside.telegrams.length;
  await s.jobs.run();
  await wait(60);
  assert.equal(s.outside.telegrams.length, sent);
  assert.ok((await prisma.request.findFirstOrThrow()).remindAt! > new Date());
  // Taken by someone: nothing more. A second person cannot take it.
  const id = (await prisma.request.findFirstOrThrow()).id;
  assert.equal((await shopApi('PATCH', `/requests/${id}`, { take: true })).status, 200);
  assert.equal((await shopApi('PATCH', `/requests/${id}`, { take: true }, await s.login('one@alpha.test'))).status, 409);
  await past();
  await s.jobs.run();
  assert.equal((await prisma.request.findFirstOrThrow()).remindAt, null);
});

test('Today shows real numbers of this shop only', async () => {
  await count(2);
  await s.staffOnline('one@alpha.test');
  const c = await s.call('beta');
  await agent(c.id, 'ready');
  await agent(c.id, 'ticket', { ...who, id: 't', problem: 'x' });
  const today = (await shopApi('GET', '/dashboard')).data;
  assert.deepEqual([today.atWork.map((p: Body) => p.name), today.lowStock, today.openTickets, today.waitingOrders, today.callBacks], [['one alpha'], [{ id: shops.alpha.productId, name: SOFA, free: 2 }], 0, 0, 0]);
});

test('old data goes: solved tickets, sent alerts and old attendance', async () => {
  const old = new Date(Date.now() - 400 * 86_400_000);
  const base = { shopId: shops.alpha.id, name: 'x', phone: '1', problem: 'p', source: 'ai', dueAt: old };
  await prisma.ticket.createMany({ data: [{ ...base, number: 1, clientId: 'a', status: 'SOLVED', solvedAt: old }, { ...base, number: 2, clientId: 'b' }] });
  await prisma.notice.create({ data: { shopId: shops.alpha.id, key: 'k', channel: 'email', sendTo: 'x', body: '', status: 'SENT', createdAt: old } });
  await prisma.attendance.create({ data: { shopId: shops.alpha.id, userId: shops.alpha.people.one, state: 'FINISHED', punchInAt: old, punchOutAt: old } });
  await deleteOldCalls();
  assert.deepEqual([(await prisma.ticket.findMany()).map((t) => t.number), await prisma.notice.count(), await prisma.attendance.count()], [[2], 0, 0]);
});

test('the PDF holds long orders and Telugu names', async () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ name: `టేకు సోఫా ${i}`, quantity: 1, priceInr: 100, offerText: i % 2 ? null : 'Offer price ₹100 each, until 31 December' }));
  const pdf = await makeOrderPdf({ more: [], orderNo: 7, callId: 'abcdefghijk', stage: 'NEW', name: 'శ్రీనివాస్', phone: '9', totalInr: 3000, createdAt: new Date(), items, shop: { name: 'श्री दुकान', phone: '1', slug: 'x', timezone: 'Asia/Kolkata' } });
  assert.ok(pdf.content.length > 50_000);
  if (process.env.PDF_OUT) import('node:fs').then((fs) => fs.writeFileSync(process.env.PDF_OUT!, pdf.content));
});

