import { createCanvas, GlobalFonts, type Image, loadImage } from '@napi-rs/canvas';
import type { OrderStage } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { config, webAddress } from './config.js';
import { callCode, formatRupees } from './format.js';
import { drawReceipt, pictureToPdf, type Pen, type Receipt, type ReceiptPicture, WIDTH } from './receipt.js';

/*
 * The PDF that goes with an email. It is made here, and never taken from the customer,
 * so nobody can send a changed order in the shop's name.
 */

export interface PdfOrder {
  orderNo: number; callId: string; stage: OrderStage | null; name: string; phone: string; totalInr: number | null; createdAt: Date;
  items: Array<{ name: string; quantity: number; priceInr: number | null; offerText: string | null }>;
  shop: { name: string; phone: string; slug: string; timezone: string };
  more: Array<{ id: string; name: string; priceInr: number; listPriceInr: number | null; photo: Uint8Array | null }>;
}

const SCALE = 1.6;

let fontsReady = false;
/** The server has no fonts of its own, so ours come with the program. Loaded only when the first PDF is made. */
function loadFonts(): void {
  if (fontsReady) return;
  const find = createRequire(import.meta.url).resolve;
  for (const [pack, part, name] of [['noto-sans', 'latin', 'Latin'], ['noto-sans', 'latin-ext', 'Extra'], ['noto-sans-telugu', 'telugu', 'Telugu'], ['noto-sans-devanagari', 'devanagari', 'Hindi']] as const) {
    for (const weight of [400, 700]) {
      GlobalFonts.registerFromPath(find(`@fontsource/${pack}/files/${pack}-${part}-${weight}-normal.woff2`), `${name}${weight}`);
    }
  }
  fontsReady = true;
}
const font = (weight: 'normal' | 'bold', size: number) => {
  const w = weight === 'bold' ? 700 : 400;
  return `${size}px Latin${w}, Extra${w}, Telugu${w}, Hindi${w}`;
};

export function orderStatus(stage: OrderStage | null): string {
  if (stage === 'CONFIRMED') return 'Confirmed by the shop';
  if (stage === 'DELIVERED') return 'Delivered';
  if (stage === 'CANCELLED') return 'Cancelled';
  return 'Order request. The shop will call you to confirm it.';
}

/** A picture that cannot be opened is left out. It must never stop the receipt. */
async function open(data: Uint8Array | Buffer | null): Promise<ReceiptPicture | null> {
  if (!data) return null;
  const image = await loadImage(Buffer.from(data)).catch(() => null);
  return image && { source: image, width: image.width, height: image.height };
}
let logo: Promise<ReceiptPicture | null> | undefined;

export async function makeOrderPdf(order: PdfOrder): Promise<{ name: string; content: Buffer }> {
  loadFonts();
  logo ??= readFile(new URL('../assets/logo.png', import.meta.url)).then(open, () => null);
  const callLink = `${webAddress}/call/${order.shop.slug}`;
  const receipt: Receipt = {
    ...order, callId: callCode(order.callId), status: orderStatus(order.stage),
    tone: order.stage === 'CONFIRMED' || order.stage === 'DELIVERED' ? 'good' : order.stage === 'CANCELLED' ? 'bad' : 'open',
    date: order.createdAt.toLocaleString('en-IN', { timeZone: order.shop.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }),
    shop: { name: order.shop.name, phone: order.shop.phone, callLink },
    more: await Promise.all(order.more.map(async (m) => ({ ...m, link: `${callLink}?product=${m.id}`, picture: await open(m.photo) }))),
    brand: { logo: await logo, phone: config.BRAND_PHONE ?? null },
  };
  const first = createCanvas(10, 10).getContext('2d');
  const tools = { font, money: formatRupees, picture: () => {} };
  const { height } = drawReceipt(first as unknown as Pen, tools, receipt, 0, false);
  const canvas = createCanvas(Math.round(WIDTH * SCALE), Math.round(height * SCALE));
  const pen = canvas.getContext('2d');
  pen.scale(SCALE, SCALE);
  const { links } = drawReceipt(pen as unknown as Pen, { ...tools, picture: (source, from, to) => pen.drawImage(source as Image, ...from, ...to) }, receipt, height, true);
  const jpeg = await canvas.encode('jpeg', 88);
  return { name: `Order-${order.orderNo}-${order.shop.slug}.pdf`, content: Buffer.from(pictureToPdf(jpeg, canvas.width, canvas.height, `Order ${order.orderNo}`, links)) };
}
