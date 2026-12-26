import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionToken, createTemporaryPassword, hashPassword, verifyPassword, verifySessionToken } from '../auth.js';
import { describeHours, openStatus, startOfDay, type WeeklyHours } from '../hours.js';
import { cleanPhone, searchKnowledge } from '../knowledge.js';
import { createRateLimiter } from '../rateLimit.js';

const products = [
  { name: 'Teakwood 3-Seater Sofa', aliases: 'couch, సోఫా, सोफा', category: 'Living Room', priceInr: 42000, description: 'Washable cushions.' },
  { name: 'Ergonomic Mesh Office Chair', aliases: 'chair, kurchi, kursi, కుర్చీ, कुर्सी', category: 'Office', priceInr: 8900, description: 'Mesh back.' },
  { name: '6-Seater Dining Table Set', aliases: 'డైనింగ్ టేబుల్', category: 'Dining', priceInr: 48000, description: 'With 6 cushioned chairs.' },
];
const answers = [
  { question: 'Do you offer home delivery?', aliases: 'డెలివరీ, shipping', answer: 'Yes, within the city.' },
  { question: 'What is your warranty policy?', aliases: '', answer: '3 years on frames.' },
];
const first = (q: string) => {
  const r = searchKnowledge(q, products, answers);
  return r.products[0]?.name ?? r.answers[0]?.question ?? null;
};

test('search understands Telugu, Hindi, plurals, spelling slips and everyday words', () => {
  const sofa = 'Teakwood 3-Seater Sofa';
  for (const q of ['sofa price', 'sofas', 'do you have a sofa', 'సోఫా ధర ఎంత', 'सोफा की कीमत', 'couch', 'teak sofa', 'soffa']) assert.equal(first(q), sofa, q);
  for (const q of ['kurchi', 'office chair ki keemat', 'కుర్చీ', 'कुर्सी', 'chairs']) assert.equal(first(q), 'Ergonomic Mesh Office Chair', q);
  assert.equal(first('dining tables'), '6-Seater Dining Table Set');
  assert.equal(first('delivery unda'), 'Do you offer home delivery?');
  assert.equal(first('డెలివరీ'), 'Do you offer home delivery?');
});

test('search finds nothing for things the shop does not sell', () => {
  for (const q of ['granite marble slab', 'mobile phone', 'గ్రానైట్', '', '???', 'price']) assert.equal(first(q), null, q);
});

test('phone numbers work in every script and bad ones are refused', () => {
  assert.equal(cleanPhone('+91 90000-00000'), '9000000000');
  assert.equal(cleanPhone('౯౦౦౦౦౦౦౦౦౧'), '9000000001');
  assert.equal(cleanPhone('091234 56789'), '9123456789');
  assert.equal(cleanPhone('+91 91234 56789'), '9123456789');
  assert.equal(cleanPhone('९००००००००२'), '9000000002');
  for (const bad of ['12345', 'call me', '', '9000000000<script>', '1234567890123456', '112334556789', '+1 212 555 01234', '900000000']) assert.equal(cleanPhone(bad), null, bad);
});

test('opening hours use the shop time zone', () => {
  const day = { open: '10:00', close: '20:00' };
  const hours: WeeklyHours = { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: null };
  assert.equal(describeHours(hours), 'Monday to Saturday 10:00 AM to 8:00 PM; Sunday closed');
  const at = (iso: string) => openStatus(hours, 'Asia/Kolkata', new Date(iso));
  assert.deepEqual(at('2026-12-26T04:30:00Z'), { isOpen: true, text: 'Open now, until 8:00 PM' }); // Saturday 10:00
  assert.equal(at('2026-12-26T04:29:00Z')!.text, 'Closed now, opens today at 10:00 AM');
  assert.equal(at('2026-12-26T14:30:00Z')!.text, 'Closed now, opens Monday at 10:00 AM'); // Saturday 20:00
  assert.equal(at('2026-12-27T06:00:00Z')!.text, 'Closed now, opens tomorrow at 10:00 AM');
  assert.equal(openStatus(null, 'Asia/Kolkata'), null);
  assert.equal(startOfDay('Asia/Kolkata', new Date('2026-12-26T20:00:00Z')).toISOString(), '2026-12-26T18:30:00.000Z');
});

test('login tokens cannot be changed, reused after expiry, or forged', async () => {
  const token = createSessionToken({ sub: 'u1', ver: 3 });
  assert.equal(verifySessionToken(token)?.sub, 'u1');
  const [body, sig] = token.split('.') as [string, string];
  const changed = Buffer.from(JSON.stringify({ sub: 'u2', ver: 3, exp: Date.now() + 1e6 })).toString('base64url');
  assert.equal(verifySessionToken(`${changed}.${sig}`), null);
  assert.equal(verifySessionToken(`${body}.x`), null);
  assert.equal(verifySessionToken(createSessionToken({ sub: 'u1', ver: 1 }, undefined, -1)), null);
  const hash = await hashPassword('secret-password');
  assert.ok(hash.startsWith('$argon2id$'));
  assert.equal(await verifyPassword(hash, 'secret-password'), true);
  assert.equal(await verifyPassword(hash, 'wrong'), false);
  assert.notEqual(createTemporaryPassword(), createTemporaryPassword());
});

test('the limiter blocks, then opens again', () => {
  const limiter = createRateLimiter({ windowMs: 1000, maxRequests: 2, what: 'x' });
  assert.deepEqual([0, 1, 2].map((t) => limiter.check('ip', t).allowed), [true, true, false]);
  assert.equal(limiter.check('other', 3).allowed, true);
  assert.equal(limiter.check('ip', 1001).allowed, true);
});
