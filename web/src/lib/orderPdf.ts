import type { OrderStage } from './api';
import { formatRupees } from './format';
import { photoUrl } from './photos';
import { drawReceipt, pictureToPdf, WIDTH, type Pen, type Receipt, type ReceiptPicture } from './receipt';

export interface OrderSummary {
  orderNo: number; callId: string; stage: OrderStage | null; name: string; phone: string; totalInr: number | null;
  items: Array<{ name: string; quantity: number; priceInr: number | null; offerText?: string | null }>;
  createdAt: string; updatedAt: string; shop: { name: string; phone: string; slug: string };
  more?: Array<{ id: string; name: string; priceInr: number; listPriceInr: number | null; photo: string | null }>;
  brandPhone?: string | null;
}

/** A short form of the call's ID. The same code is in the dashboard, on the customer's screen and in the PDF. */
export const callCode = (callId: string) => callId.slice(-8).toUpperCase();

export function orderStatus(stage: OrderStage | null): string {
  if (stage === 'CONFIRMED') return 'Confirmed by the shop';
  if (stage === 'DELIVERED') return 'Delivered';
  if (stage === 'CANCELLED') return 'Cancelled';
  return 'Order request. The shop will call you to confirm it.';
}
export const pdfName = (order: OrderSummary) => `Order-${order.orderNo}-${order.shop.slug}.pdf`;

const SCALE = 2;
const BODY = '"Inter Variable", "Noto Sans Telugu", "Noto Sans Devanagari", sans-serif';
const HEAD = '"Space Grotesk Variable", "Noto Sans Telugu", "Noto Sans Devanagari", sans-serif';
const font = (weight: 'normal' | 'bold', size: number, head = false) => `${weight === 'bold' ? 600 : 400} ${size}px ${head ? HEAD : BODY}`;

/** A picture that is slow or missing is left out. The receipt itself must always work. */
function open(url: string): Promise<ReceiptPicture | null> {
  return new Promise((resolve) => {
    const image = new Image();
    const give = (value: ReceiptPicture | null) => { window.clearTimeout(late); resolve(value); };
    const late = window.setTimeout(() => give(null), 5000);
    if (new URL(url, window.location.href).origin !== window.location.origin) image.crossOrigin = 'anonymous';
    image.onload = () => give({ source: image, width: image.naturalWidth || 192, height: image.naturalHeight || 192 });
    image.onerror = () => give(null);
    image.src = url;
  });
}

/** The page is drawn like a picture, so names in Telugu and Hindi look right on every phone. */
async function draw(order: OrderSummary) {
  const callLink = `${window.location.origin}/call/${order.shop.slug}`;
  const more = order.more ?? [];
  const [logo, ...photos] = await Promise.all([
    open('/icon-192.png'), // A PNG, because some browsers do not draw our SVG into a picture.
    ...more.map((m) => (m.photo ? open(photoUrl(m.photo, true)) : null)),
    ...[font('bold', 27, true), font('normal', 15), font('bold', 15)].map((f) => document.fonts.load(f, `₹ ${order.shop.name} ${order.name}`).then(() => null, () => null)),
  ]);
  const receipt: Receipt = {
    ...order, callId: callCode(order.callId), status: orderStatus(order.stage),
    tone: order.stage === 'CONFIRMED' || order.stage === 'DELIVERED' ? 'good' : order.stage === 'CANCELLED' ? 'bad' : 'open',
    date: new Date(order.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }),
    shop: { name: order.shop.name, phone: order.shop.phone, callLink },
    more: more.map((m, i) => ({ ...m, link: `${callLink}?product=${m.id}`, picture: photos[i] ?? null })),
    brand: { logo: logo ?? null, phone: order.brandPhone ?? null },
  };
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d')!;
  const tools = { font, money: formatRupees, picture: (source: unknown, from: [number, number, number, number], to: [number, number, number, number]) => pen.drawImage(source as HTMLImageElement, ...from, ...to) };
  const { height } = drawReceipt(pen as unknown as Pen, tools, receipt, 0, false);
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  pen.scale(SCALE, SCALE);
  const { links } = drawReceipt(pen as unknown as Pen, tools, receipt, height, true);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the PDF.'))), 'image/jpeg', 0.9));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height, links };
}

export async function downloadOrderPdf(order: OrderSummary): Promise<void> {
  const { jpeg, width, height, links } = await draw(order);
  const url = URL.createObjectURL(new Blob([pictureToPdf(jpeg, width, height, `Order ${order.orderNo}`, links) as BlobPart], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = pdfName(order);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
