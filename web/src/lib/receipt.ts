/*
 * Draws the order PDF. The same file is in server/src/receipt.ts (for emails) and web/src/lib/receipt.ts (for the
 * customer's download), so both always look the same. A server test checks that the two files are equal.
 * It uses nothing from the browser or from Node, only the drawing pen it gets.
 */

export interface Pen {
  font: string;
  fillStyle: unknown;
  textAlign: string;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
}
export interface ReceiptPicture { source: unknown; width: number; height: number }
export interface Receipt {
  orderNo: number; status: string; tone: 'good' | 'bad' | 'open'; date: string; name: string; phone: string; callId: string; totalInr: number | null;
  items: Array<{ name: string; quantity: number; priceInr: number | null; offerText?: string | null }>;
  shop: { name: string; phone: string; callLink: string };
  more: Array<{ name: string; priceInr: number; listPriceInr: number | null; link: string; picture: ReceiptPicture | null }>;
  /** Our own mark: the logo, and a phone number when there is one. */
  brand: { logo: ReceiptPicture | null; phone: string | null };
}
export interface Tools {
  font: (weight: 'normal' | 'bold', size: number, head?: boolean) => string;
  money: (rupees: number) => string;
  picture: (source: unknown, from: [number, number, number, number], to: [number, number, number, number]) => void;
}
export interface PdfLink { x: number; y: number; width: number; height: number; url: string }

export const WIDTH = 794; // A4 at 96 dots an inch
const HEIGHT = 1123;
const LEFT = 64;
const RIGHT = WIDTH - 64;
const BAND = 104;
export const BRAND_SITE = 'akashavyomlabs.vercel.app';

/** Draws the whole page. With draw=false it only works out the height, so a long order gets a longer page and nothing is cut. */
export function drawReceipt(pen: Pen, tools: Tools, order: Receipt, pageHeight: number, draw: boolean): { height: number; links: PdfLink[] } {
  const links: PdfLink[] = [];
  let y = 0;
  const lines = (value: string, font: string, width: number, most = 99): string[] => {
    pen.font = font;
    const out: string[] = [];
    let line = '';
    for (const word of value.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && pen.measureText(next).width > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
    if (out.length <= most) return out;
    return [...out.slice(0, most - 1), `${out[most - 1]!.slice(0, 40)}…`];
  };
  const text = (value: string, x: number, font: string, color: string, align: 'left' | 'right' = 'left') => {
    if (!draw) return;
    pen.font = font;
    pen.fillStyle = color;
    pen.textAlign = align;
    pen.fillText(value, x, y);
  };
  const box = (color: string, x: number, top: number, width: number, height: number) => {
    if (!draw) return;
    pen.fillStyle = color;
    pen.fillRect(x, top, width, height);
  };
  /** Fills the frame completely and cuts what does not fit, like a photo in a shop window. */
  const photo = (picture: ReceiptPicture, x: number, top: number, width: number, height: number) => {
    if (!draw) return;
    const scale = Math.max(width / picture.width, height / picture.height);
    const [w, h] = [width / scale, height / scale];
    tools.picture(picture.source, [(picture.width - w) / 2, (picture.height - h) / 2, w, h], [x, top, width, height]);
  };
  const { font, money } = tools;

  box('#ffffff', 0, 0, WIDTH, pageHeight);
  box('#080b12', 0, 0, WIDTH, 128);
  box('#2563eb', 0, 128, WIDTH, 4);
  const shopLines = lines(order.shop.name, font('bold', 27, true), 440, 2);
  y = shopLines.length === 1 ? 62 : 48;
  for (const line of shopLines) { text(line, LEFT, font('bold', 27, true), '#ffffff'); y += 32; }
  text(order.shop.phone, LEFT, font('normal', 15), '#a9b6c9');
  y = 62;
  text(`Order ${order.orderNo}`, RIGHT, font('bold', 27, true), '#ffffff', 'right');
  y = 92;
  text(order.date, RIGHT, font('normal', 14), '#a9b6c9', 'right');

  y = 180;
  text(order.status, LEFT, font('bold', 18), { good: '#15803d', bad: '#b91c1c', open: '#1d4ed8' }[order.tone]);
  y += 40;
  for (const [label, value] of [['Name', order.name], ['Phone', order.phone], ['Call ID', order.callId]] as const) {
    text(label, LEFT, font('normal', 15), '#526077');
    for (const line of lines(value, font('bold', 15), 480)) { text(line, LEFT + 90, font('bold', 15), '#080b12'); y += 25; }
  }
  y += 22;
  text('Item', LEFT, font('bold', 14), '#526077');
  text('Quantity', 480, font('bold', 14), '#526077', 'right');
  text('Price', 600, font('bold', 14), '#526077', 'right');
  text('Amount', RIGHT, font('bold', 14), '#526077', 'right');
  y += 14;
  box('#94a3b8', LEFT, y, RIGHT - LEFT, 1);
  for (const item of order.items) {
    y += 28;
    const top = y;
    for (const line of lines(item.name, font('normal', 15), 330)) { text(line, LEFT, font('normal', 15), '#080b12'); y += 21; }
    for (const line of item.offerText ? lines(item.offerText, font('normal', 13), 330) : []) { text(line, LEFT, font('normal', 13), '#6b3fc0'); y += 18; }
    const bottom = y;
    y = top;
    text(String(item.quantity), 480, font('normal', 15), '#080b12', 'right');
    if (item.priceInr !== null) {
      text(money(item.priceInr), 600, font('normal', 15), '#080b12', 'right');
      text(money(item.priceInr * item.quantity), RIGHT, font('normal', 15), '#080b12', 'right');
    }
    y = bottom - 7;
    box('#e2e8f0', LEFT, y, RIGHT - LEFT, 1);
  }
  if (order.totalInr !== null) {
    y += 38;
    text('Total', LEFT, font('bold', 21, true), '#080b12');
    text(money(order.totalInr), RIGHT, font('bold', 21), '#080b12', 'right');
  }
  y += 44;
  for (const note of ['This is a summary of your call. It is not a bill and not a payment request.', `Questions? Call ${order.shop.name} on ${order.shop.phone} and say your order number.`]) {
    for (const line of lines(note, font('normal', 14), RIGHT - LEFT)) { text(line, LEFT, font('normal', 14), '#526077'); y += 22; }
  }

  if (order.more.length > 0) {
    y += 34;
    for (const line of lines(`More from ${order.shop.name}`, font('bold', 19, true), RIGHT - LEFT, 2)) { text(line, LEFT, font('bold', 19, true), '#080b12'); y += 26; }
    y -= 6;
    const gap = 18;
    const width = (RIGHT - LEFT - gap * 2) / 3;
    const top = y;
    let lowest = y;
    for (const [i, product] of order.more.entries()) {
      const x = LEFT + i * (width + gap);
      box('#eef2f8', x, top, width, 148);
      if (product.picture) photo(product.picture, x, top, width, 148);
      else {
        y = top + 90;
        text([...product.name][0] ?? '', x + 18, font('bold', 44, true), '#a9b6c9');
      }
      y = top + 172;
      for (const line of lines(product.name, font('bold', 14), width, 2)) { text(line, x, font('bold', 14), '#080b12'); y += 20; }
      y += 2;
      text(money(product.priceInr), x, font('bold', 15), '#1d4ed8');
      if (product.listPriceInr) {
        y += 19;
        text(`Offer. Normal price ${money(product.listPriceInr)}`, x, font('normal', 12), '#6b3fc0');
      }
      lowest = Math.max(lowest, y);
      links.push({ x, y: top, width, height: y + 8 - top, url: product.link });
    }
    y = lowest + 34;
    text('Tap a product to call the shop about it, free, from your browser.', LEFT, font('normal', 14), '#1d4ed8');
    links.push({ x: LEFT, y: y - 16, width: RIGHT - LEFT, height: 24, url: order.shop.callLink });
  }

  const height = Math.max(HEIGHT, Math.ceil(y + 44 + BAND));
  const top = pageHeight - BAND;
  box('#080b12', 0, top, WIDTH, BAND);
  if (order.brand.logo && draw) tools.picture(order.brand.logo.source, [0, 0, order.brand.logo.width, order.brand.logo.height], [LEFT - 6, top + 22, 60, 60]);
  y = top + 50;
  text('Dhwani', LEFT + 68, font('bold', 24, true), '#ffffff');
  y = top + 74;
  text('by AkashaVyom Labs', LEFT + 68, font('normal', 14), '#a9b6c9');
  y = top + 48;
  text('Do you have a shop? Our AI answers your calls too.', RIGHT, font('bold', 14), '#ffffff', 'right');
  y = top + 74;
  text(order.brand.phone ? `Call ${order.brand.phone}` : BRAND_SITE, RIGHT, font('bold', 15), '#7db4ff', 'right');
  links.push({ x: 0, y: top, width: WIDTH, height: BAND, url: order.brand.phone ? `tel:${order.brand.phone.replace(/[^\d+]/g, '')}` : `https://${BRAND_SITE}` });
  return { height, links };
}

/** The smallest correct PDF that holds one picture on one page, with places that can be tapped. */
export function pictureToPdf(jpeg: Uint8Array, width: number, height: number, title: string, links: PdfLink[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (id: number, ...body: Array<string | Uint8Array>) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  const safe = (value: string) => value.replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, '');
  const round = (n: number) => Math.round(n * 100) / 100;
  const pageWidth = 595.28;
  const pageHeight = round((pageWidth * height) / width);
  const scale = pageWidth / WIDTH;
  const annots = links
    .map((l) => `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${round(l.x * scale)} ${round(pageHeight - (l.y + l.height) * scale)} ${round((l.x + l.width) * scale)} ${round(pageHeight - l.y * scale)}] /A << /S /URI /URI (${safe(l.url)}) >> >>`)
    .join('\n');
  const drawing = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`;
  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R /Annots [${annots}] >>`);
  object(4, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
  object(5, `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
  object(6, `<< /Title (${safe(title)}) /Producer (Dhwani by AkashaVyom Labs) >>`);
  const start = size;
  push(`xref\n0 7\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
