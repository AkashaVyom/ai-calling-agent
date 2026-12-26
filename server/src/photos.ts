import { createCanvas, loadImage } from '@napi-rs/canvas';
import { prisma, withDbRetry } from './db.js';
import { AppError } from './errors.js';
import { quote } from './offers.js';

export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 450 * 1024;
const MAX_SIDE = 1600;
const SMALL_SIDE = 360;

/** Width and height from the file itself, before the whole picture is opened. Null means it is not a normal JPEG. */
export function jpegSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < data.length; ) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7) };
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

/** The browser already made the photo small. Here we check it and draw both sizes again, so hidden data such as the place where it was taken is gone. */
export async function addPhoto(shopId: string, productId: string, file: Buffer): Promise<{ id: string }> {
  const size = jpegSize(file);
  if (!size || size.width < 1 || size.height < 1 || size.width > MAX_SIDE || size.height > MAX_SIDE) throw new AppError(400, 'We could not read this photo. Please choose another one.');
  const image = await loadImage(file).catch(() => { throw new AppError(400, 'We could not read this photo. Please choose another one.'); });
  const draw = (longest: number, quality: number) => {
    const scale = Math.min(1, longest / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#ffffff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.encode('jpeg', quality);
  };
  const [data, small] = await Promise.all([draw(1200, 80), draw(SMALL_SIDE, 78)]);
  return prisma.$transaction(async (tx) => {
    // Waits for other uploads of the same product, so five stays five.
    const found = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Product" WHERE "id" = ${productId} AND "shopId" = ${shopId} FOR UPDATE`;
    if (found.length === 0) throw new AppError(404, 'We could not find this product.');
    const old = await tx.productPhoto.findMany({ where: { productId }, select: { position: true }, orderBy: { position: 'desc' } });
    if (old.length >= MAX_PHOTOS) throw new AppError(409, `A product can have up to ${MAX_PHOTOS} photos. Delete one first.`);
    return tx.productPhoto.create({ data: { shopId, productId, position: (old[0]?.position ?? -1) + 1, data: new Uint8Array(data), small: new Uint8Array(small) }, select: { id: true } });
  });
}

/** The first photo is the main one: it is used in lists, emails and receipts. */
export async function sortPhotos(shopId: string, productId: string, ids: string[]): Promise<void> {
  await prisma.$transaction(ids.map((id, position) => prisma.productPhoto.updateMany({ where: { id, productId, shopId }, data: { position } })));
}

export const photoIds = { photos: { orderBy: { position: 'asc' as const }, select: { id: true } } };

export interface ShownProduct { id: string; name: string; description: string; priceInr: number; listPriceInr: number | null; offerText: string | null; available: boolean; photos: string[] }

/** What a customer may see of a product. */
export async function shownProducts(shop: { id: string; timezone: string }, where: { id?: string; withPhotos?: boolean; take?: number }): Promise<ShownProduct[]> {
  const now = new Date();
  const products = await withDbRetry(() =>
    prisma.product.findMany({
      where: { shopId: shop.id, isActive: true, ...(where.id ? { id: where.id } : {}), ...(where.withPhotos ? { photos: { some: {} } } : {}) },
      include: { ...photoIds, offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } } },
      orderBy: [{ featured: 'desc' }, { name: 'asc' }], take: where.take ?? 1,
    })
  );
  return products.map((p) => {
    const q = quote(p, p.offers, 1, shop.timezone, now);
    return { id: p.id, name: p.name, description: p.description, priceInr: q.priceInr, listPriceInr: q.offerText ? q.listPriceInr : null, offerText: q.offerText, available: q.available, photos: p.photos.map((x) => x.id) };
  });
}

export interface MoreProduct { id: string; name: string; priceInr: number; listPriceInr: number | null; photo: string | null }
const MORE = 3;

/** Other things from the same shop for the end of a receipt: the shop's own picks first, then offers, photos and the same kind of product. */
export async function moreProducts(shopId: string, orderedNames: string[]): Promise<MoreProduct[]> {
  const now = new Date();
  const [shop, products] = await withDbRetry(() =>
    Promise.all([
      prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: { showMore: true, timezone: true } }),
      prisma.product.findMany({ where: { shopId, isActive: true }, include: { photos: { orderBy: { position: 'asc' }, take: 1, select: { id: true } }, offers: { where: { startsAt: { lte: now }, endsAt: { gt: now } } } }, take: 2000 }),
    ])
  );
  if (!shop.showMore) return [];
  const ordered = new Set(orderedNames);
  const kinds = new Set(products.filter((p) => ordered.has(p.name)).map((p) => p.category));
  return products
    .filter((p) => !ordered.has(p.name))
    .map((p) => ({ p, q: quote(p, p.offers, 1, shop.timezone, now) }))
    .filter(({ q }) => q.available)
    .map(({ p, q }) => ({ p, q, points: (p.featured ? 8 : 0) + (q.offerText ? 4 : 0) + (p.photos.length > 0 ? 2 : 0) + (kinds.has(p.category) ? 1 : 0) }))
    .sort((a, b) => b.points - a.points || a.p.name.localeCompare(b.p.name))
    .slice(0, MORE)
    .map(({ p, q }) => ({ id: p.id, name: p.name, priceInr: q.priceInr, listPriceInr: q.offerText ? q.listPriceInr : null, photo: p.photos[0]?.id ?? null }));
}
