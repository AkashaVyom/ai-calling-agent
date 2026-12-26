import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, afterEach, beforeEach, test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { prisma } from '../db.js';
import { makeOrderPdf } from '../orderPdf.js';
import { jpegSize, moreProducts } from '../photos.js';
import { resetData, startServer, until } from './helpers.js';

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

function picture(width = 800, height = 600, color = '#2563eb'): Buffer {
  const canvas = createCanvas(width, height);
  const pen = canvas.getContext('2d');
  pen.fillStyle = color;
  pen.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/jpeg', 80);
}
async function upload(productId: string, body: Buffer, token = admin, type = 'image/jpeg') {
  const res = await fetch(`${s.url}/api/shop/products/${productId}/photos`, { method: 'POST', headers: { 'Content-Type': type, Authorization: `Bearer ${token}` }, body: new Uint8Array(body) });
  return { status: res.status, data: (await res.json()) as { id: string; error: string } };
}

test('photos: five at most even at the same moment, only by the admin, only for the own shop', async () => {
  const id = shops.alpha.productId;
  const results = await Promise.all(Array.from({ length: 8 }, () => upload(id, picture())));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 201, 201, 409, 409, 409]);
  assert.equal((await upload(id, picture(), await s.login('one@alpha.test'))).status, 403);
  assert.equal((await upload(shops.beta.productId, picture())).status, 404);
  const rows = await prisma.productPhoto.findMany({ orderBy: { position: 'asc' } });
  assert.deepEqual(rows.map((r) => r.position), [0, 1, 2, 3, 4]);
  const beta = await s.login('admin@beta.test');
  await s.api('DELETE', `/api/shop/photos/${rows[0]!.id}`, { token: beta });
  assert.equal(await prisma.productPhoto.count(), 5);
  await s.api('PUT', `/api/shop/products/${id}/photos`, { token: admin, body: { ids: [rows[4]!.id, ...rows.slice(0, 4).map((r) => r.id)] } });
  assert.equal((await s.api('GET', '/api/shop/products', { token: admin })).data.products[0].photos[0], rows[4]!.id);
  await s.api('DELETE', `/api/shop/photos/${rows[4]!.id}`, { token: admin });
  assert.equal((await upload(id, picture())).status, 201, 'there is room again');
});

test('photos: other files, wrong sizes and hidden data are not kept', async () => {
  const id = shops.alpha.productId;
  assert.equal((await upload(id, Buffer.from('<svg onload=alert(1)>'))).status, 400);
  assert.equal((await upload(id, picture().subarray(0, 40))).status, 400);
  assert.equal((await upload(id, picture(2000, 100))).status, 400);
  assert.equal((await upload(id, Buffer.alloc(500 * 1024, 1))).status, 413);
  const file = picture(1500, 1000);
  const secret = Buffer.from('GPS 17.3850 78.4867');
  const marked = Buffer.concat([file.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, secret.length + 2]), secret, file.subarray(2)]);
  assert.deepEqual(jpegSize(marked), { width: 1500, height: 1000 });
  const { status, data } = await upload(id, marked);
  assert.equal(status, 201);
  for (const [path, width] of [['', 1200], ['/small', 360]] as const) {
    const res = await fetch(`${s.url}/api/public/photos/${data.id}${path}`);
    const body = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([res.status, res.headers.get('content-type')], [200, 'image/jpeg']);
    assert.match(res.headers.get('cache-control')!, /immutable/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.ok(!body.includes(secret), 'the place is removed');
    assert.equal((await loadImage(body)).width, width);
  }
  assert.equal((await fetch(`${s.url}/api/public/photos/nothing`)).status, 404);
});

test('customers see photos before the call, and what the AI or the staff show during it', async () => {
  const { id } = (await upload(shops.alpha.productId, picture())).data;
  await prisma.product.create({ data: { shopId: shops.alpha.id, name: 'Lamp', category: 'Light', priceInr: 500, description: '' } });
  await prisma.product.create({ data: { shopId: shops.alpha.id, name: 'Secret', category: 'Light', priceInr: 1, description: '', isActive: false, photos: { create: { position: 0, data: new Uint8Array(1), small: new Uint8Array(1) } } } });
  const page = (await s.api('GET', '/api/public/shops/alpha')).data;
  assert.deepEqual(page.showcase.map((p: { name: string; photos: string[] }) => [p.name, p.photos]), [['alpha Teak Sofa', [id]]]);
  const c = await s.call();
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  const customer = s.open({ role: 'customer', callId: c.id, key: c.key });
  const shown: string[] = [];
  customer.socket.on('call:product', (d: { product: { name: string } }) => shown.push(d.product.name));
  await until(() => customer.seen.state, 'page');
  const show = (product: string) => s.api('POST', `/api/agent/${c.id}/show-product`, { agent: c.id, body: { product } });
  assert.match((await show('Lamp')).data.problem, /no photos/);
  assert.equal((await show('sofa')).data.shown, 'alpha Teak Sofa');
  await until(() => shown.length === 1, 'shown by AI');
  const one = await s.staffOnline('one@alpha.test');
  const staffShow = (productId: string, token = one.token) => s.api('POST', `/api/calls/${c.id}/staff/show`, { token, body: { productId } });
  assert.equal((await staffShow(shops.alpha.productId)).status, 409, 'only in your own call');
  await s.api('POST', `/api/calls/${c.id}/staff/take-over`, { token: one.token });
  assert.equal((await staffShow(shops.beta.productId)).status, 404);
  assert.equal((await staffShow(shops.alpha.productId)).status, 200);
  await until(() => shown.length === 2, 'shown by staff');
});

test('receipts: other products of the same shop, our mark, and places to tap; the shop can switch the products off', async () => {
  const add = (name: string, data = {}) => prisma.product.create({ data: { shopId: shops.alpha.id, name, category: 'Living Room', priceInr: 100, description: '', ...data } });
  await add('Plain');
  await add('Gone', { inStock: false, featured: true });
  await add('Hidden', { isActive: false, featured: true });
  const star = await add('Zebra rug', { featured: true, category: 'Rugs' });
  await add('Offer lamp', { offers: { create: { type: 'PERCENT_OFF', value: 10, startsAt: new Date(0), endsAt: new Date(Date.now() + 1e9) } } });
  await upload(star.id, picture());
  const more = await moreProducts(shops.alpha.id, ['alpha Teak Sofa']);
  assert.deepEqual(more.map((m) => [m.name, m.priceInr, m.listPriceInr]), [['Zebra rug', 100, null], ['Offer lamp', 90, 100], ['Plain', 100, null]]);

  const c = await s.call();
  await s.api('POST', `/api/agent/${c.id}/ready`, { agent: c.id });
  await s.api('POST', `/api/agent/${c.id}/order`, { agent: c.id, body: { name: 'T', phone: '9000000000', items: [{ product: 'alpha Teak Sofa', quantity: 1 }] } });
  await s.api('POST', `/api/calls/${c.id}/email`, { key: c.key, body: { email: 'a@b.test' } });
  const codeMail = s.outside.emails[0]!.html;
  assert.match(codeMail, /AkashaVyom Labs/);
  assert.doesNotMatch(codeMail, /More from/, 'the code email has no adverts');
  await s.api('POST', `/api/calls/${c.id}/email/verify`, { key: c.key, body: { code: s.outside.codeFor('a@b.test') } });
  await s.api('POST', `/api/calls/${c.id}/hangup`, { key: c.key, body: {} });
  const mail = await until(() => s.outside.emails.find((e) => /received your order/.test(e.subject)), 'order email');
  assert.match(mail.html, /More from alpha shop.*Zebra rug.*by AkashaVyom Labs/s);
  const pdf = mail.attachment!.content.toString('latin1');
  assert.ok(pdf.includes(`/call/alpha?product=${star.id})`), 'a product can be tapped');
  assert.ok(pdf.includes('akashavyomlabs.vercel.app'));
  const request = await prisma.request.findFirstOrThrow();
  const receipt = await s.api('GET', `/api/shop/requests/${request.id}/receipt`, { token: admin });
  assert.equal(receipt.data.order.more.length, 3);
  assert.equal((await s.api('GET', `/api/shop/requests/${request.id}/receipt`, { token: await s.login('admin@beta.test') })).status, 404);
  await s.api('PATCH', `/api/shop/requests/${request.id}`, { token: admin, body: { stage: 'CANCELLED' } });
  const cancelled = await until(() => s.outside.emails.find((e) => /is cancelled/.test(e.subject)), 'cancelled');
  assert.doesNotMatch(cancelled.html, /More from/);
  await prisma.shop.update({ where: { id: shops.alpha.id }, data: { showMore: false } });
  assert.deepEqual(await moreProducts(shops.alpha.id, []), []);
});

test('both receipt files are the same, and a broken photo never stops the PDF', async () => {
  const [ours, web] = await Promise.all(['../receipt.ts', '../../../web/src/lib/receipt.ts'].map((f) => readFile(new URL(f, import.meta.url), 'utf8')));
  assert.equal(ours!.replace(/\r/g, ''), web!.replace(/\r/g, ''));
  const more = [
    { id: 'a', name: 'టేకు బుక్ షెల్ఫ్ with a very long name that needs two lines or more', priceInr: 9200, listPriceInr: 9900, photo: picture(600, 900, '#8a5a34') },
    { id: 'b', name: 'जूते का रैक', priceInr: 5400, listPriceInr: null, photo: new Uint8Array([1, 2, 3]) },
    { id: 'c', name: 'Coffee Table', priceInr: 6800, listPriceInr: null, photo: null },
  ];
  const pdf = await makeOrderPdf({ orderNo: 101, callId: 'abcdefghijk', stage: 'CONFIRMED', name: 'శ్రీనివాస్', phone: '9000000000', totalInr: 42000, createdAt: new Date(), items: [{ name: 'Teakwood Sofa', quantity: 1, priceInr: 42000, offerText: null }], shop: { name: 'Deccan Timber & Home', phone: '+91 40 0000 1234', slug: 'demo', timezone: 'Asia/Kolkata' }, more });
  assert.equal(pdf.content.toString('latin1').match(/\/Subtype \/Link/g)!.length, 5);
  if (process.env.PDF_OUT) await import('node:fs').then((fs) => fs.writeFileSync(`${process.env.PDF_OUT}2.pdf`, pdf.content));
});
