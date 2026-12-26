import type { OrderStage } from './api';
import { formatRupees } from './format';

export interface OrderSummary {
  orderNo: number; callId: string; stage: OrderStage | null; name: string; phone: string; totalInr: number | null;
  items: Array<{ name: string; quantity: number; priceInr: number | null }>;
  createdAt: string; updatedAt: string; shop: { name: string; phone: string; slug: string };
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

const WIDTH = 794; // A4 at 96 dots an inch
const HEIGHT = 1123;
const SCALE = 2;
const LEFT = 64;
const RIGHT = WIDTH - 64;
const BODY = '"Inter Variable", "Noto Sans Telugu", "Noto Sans Devanagari", sans-serif';
const HEAD = '"Space Grotesk Variable", "Noto Sans Telugu", "Noto Sans Devanagari", sans-serif';

/**
 * The page is drawn like a picture and put into a PDF. That way names in Telugu and Hindi look right on every phone,
 * which ordinary PDF fonts cannot do.
 */
async function draw(order: OrderSummary): Promise<{ jpeg: Uint8Array; width: number; height: number }> {
  await Promise.all([`600 30px ${HEAD}`, `400 15px ${BODY}`, `600 15px ${BODY}`].map((font) => document.fonts.load(font, `₹ ${order.shop.name} ${order.name}`))).catch(() => {});
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d')!;

  const lines = (text: string, font: string, width: number): string[] => {
    pen.font = font;
    const out: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && pen.measureText(next).width > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    return [...out, line];
  };

  const paint = (measureOnly: boolean): number => {
    let y = 0;
    const text = (value: string, x: number, font: string, color: string, align: CanvasTextAlign = 'left') => {
      if (measureOnly) return;
      pen.font = font;
      pen.fillStyle = color;
      pen.textAlign = align;
      pen.fillText(value, x, y);
    };
    const rule = (color = '#e2e8f0') => {
      if (measureOnly) return;
      pen.fillStyle = color;
      pen.fillRect(LEFT, y, RIGHT - LEFT, 1);
    };
    if (!measureOnly) {
      pen.fillStyle = '#ffffff';
      pen.fillRect(0, 0, WIDTH, canvas.height);
      pen.fillStyle = '#080b12';
      pen.fillRect(0, 0, WIDTH, 128);
      pen.fillStyle = '#2563eb';
      pen.fillRect(0, 128, WIDTH, 4);
    }
    const shopFont = `600 27px ${HEAD}`;
    const shopLines = lines(order.shop.name, shopFont, 440).slice(0, 2);
    y = shopLines.length === 1 ? 62 : 48;
    for (const line of shopLines) { text(line, LEFT, shopFont, '#ffffff'); y += 32; }
    text(order.shop.phone, LEFT, `400 15px ${BODY}`, '#a9b6c9');
    y = 62;
    text(`Order ${order.orderNo}`, RIGHT, `600 27px ${HEAD}`, '#ffffff', 'right');
    y = 92;
    text(new Date(order.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }), RIGHT, `400 14px ${BODY}`, '#a9b6c9', 'right');

    y = 180;
    const status = order.stage === 'CONFIRMED' || order.stage === 'DELIVERED' ? '#15803d' : order.stage === 'CANCELLED' ? '#b91c1c' : '#1d4ed8';
    text(orderStatus(order.stage), LEFT, `600 18px ${BODY}`, status);
    y += 40;
    for (const [label, value] of [['Name', order.name], ['Phone', order.phone], ['Call ID', callCode(order.callId)]] as const) {
      text(label, LEFT, `400 15px ${BODY}`, '#526077');
      for (const line of lines(value, `600 15px ${BODY}`, 480)) { text(line, LEFT + 90, `600 15px ${BODY}`, '#080b12'); y += 25; }
    }
    y += 22;
    text('Item', LEFT, `600 14px ${BODY}`, '#526077');
    text('Quantity', 480, `600 14px ${BODY}`, '#526077', 'right');
    text('Price', 600, `600 14px ${BODY}`, '#526077', 'right');
    text('Amount', RIGHT, `600 14px ${BODY}`, '#526077', 'right');
    y += 14;
    rule('#94a3b8');
    for (const item of order.items) {
      y += 28;
      const top = y;
      const names = lines(item.name, `400 15px ${BODY}`, 330);
      for (const [i, line] of names.entries()) { text(line, LEFT, `400 15px ${BODY}`, '#080b12'); if (i < names.length - 1) y += 21; }
      const bottom = y;
      y = top;
      text(String(item.quantity), 480, `400 15px ${BODY}`, '#080b12', 'right');
      text(item.priceInr === null ? '' : formatRupees(item.priceInr), 600, `400 15px ${BODY}`, '#080b12', 'right');
      text(item.priceInr === null ? '' : formatRupees(item.priceInr * item.quantity), RIGHT, `400 15px ${BODY}`, '#080b12', 'right');
      y = bottom + 14;
      rule();
    }
    if (order.totalInr !== null) {
      y += 38;
      text('Total', LEFT, `600 21px ${HEAD}`, '#080b12');
      text(formatRupees(order.totalInr), RIGHT, `600 21px ${BODY}`, '#080b12', 'right');
    }
    y += 52;
    for (const note of [
      'This is a summary of your call. It is not a bill and not a payment request.',
      `Questions? Call ${order.shop.name} on ${order.shop.phone} and say your order number.`,
    ]) {
      for (const line of lines(note, `400 14px ${BODY}`, RIGHT - LEFT)) { text(line, LEFT, `400 14px ${BODY}`, '#526077'); y += 22; }
    }
    y += 26;
    text('Made with Dhwani by AkashaVyom Labs', LEFT, `400 13px ${BODY}`, '#7b8799');
    return y + 40;
  };

  const height = Math.max(HEIGHT, Math.ceil(paint(true))); // A long order gets a longer page, so nothing is cut.
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  pen.scale(SCALE, SCALE);
  paint(false);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the PDF.'))), 'image/jpeg', 0.92));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: WIDTH * SCALE, height: height * SCALE };
}

/** The smallest correct PDF that holds one picture on one page. */
export function pictureToPdf(jpeg: Uint8Array, width: number, height: number, title: string): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (id: number, body: () => void) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  const pageWidth = 595.28;
  const pageHeight = Math.round(((pageWidth * height) / width) * 100) / 100;
  const drawing = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`;
  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  object(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  object(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  object(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  object(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push('\nendstream');
  });
  object(5, () => push(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`));
  object(6, () => push(`<< /Title (${title.replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '')}) /Producer (Dhwani) >>`));
  const start = size;
  push(`xref\n0 7\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

export async function downloadOrderPdf(order: OrderSummary): Promise<void> {
  const { jpeg, width, height } = await draw(order);
  const url = URL.createObjectURL(pictureToPdf(jpeg, width, height, `Order ${order.orderNo}`));
  const link = document.createElement('a');
  link.href = url;
  link.download = pdfName(order);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
