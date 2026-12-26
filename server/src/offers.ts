import type { Offer, Product } from '@prisma/client';
import { formatRupees } from './format.js';

export type OfferRule = Pick<Offer, 'type' | 'value' | 'minQty' | 'startsAt' | 'endsAt'>;
type Priced = Pick<Product, 'priceInr' | 'stock' | 'held' | 'inStock' | 'checkedAt'>;

export const CHECK_DAYS = 7;

const offerPrice = (price: number, offer: OfferRule) => (offer.type === 'FIXED_PRICE' ? offer.value : Math.round((price * (100 - offer.value)) / 100));
export const isRunning = (offer: OfferRule, now: Date) => offer.startsAt <= now && now < offer.endsAt;

function describe(price: number, offer: OfferRule, timezone: string): string {
  // The end is the first moment when the offer no longer works, so the last day is just before it.
  const last = new Intl.DateTimeFormat('en-IN', { timeZone: timezone, day: 'numeric', month: 'long' }).format(new Date(offer.endsAt.getTime() - 1));
  return `Offer price ${formatRupees(offerPrice(price, offer))} each${offer.minQty > 1 ? ` for ${offer.minQty} or more` : ''}, until ${last}`;
}

export interface Quote {
  priceInr: number;
  listPriceInr: number;
  offerText: string | null;
  /** Null when the shop does not count this product. */
  free: number | null;
  available: boolean;
  /** True when nobody counted it lately, so the shop must confirm. */
  oldCount: boolean;
}

/** The one place that works out a price. Staff screens, the AI and orders all use it. Offers are never added together. */
export function quote(product: Priced, offers: OfferRule[], quantity: number, timezone: string, now = new Date()): Quote {
  const best = offers
    .filter((o) => isRunning(o, now) && quantity >= o.minQty && offerPrice(product.priceInr, o) < product.priceInr)
    .sort((a, b) => offerPrice(product.priceInr, a) - offerPrice(product.priceInr, b))[0];
  const free = product.stock === null ? null : product.stock - product.held;
  return {
    priceInr: best ? offerPrice(product.priceInr, best) : product.priceInr,
    listPriceInr: product.priceInr,
    offerText: best ? describe(product.priceInr, best, timezone) : null,
    free,
    available: product.inStock && (free === null || free > 0),
    oldCount: product.stock !== null && (!product.checkedAt || now.getTime() - product.checkedAt.getTime() > CHECK_DAYS * 86_400_000),
  };
}

/** Everything the AI may say about the offers of one product, also those that need a bigger quantity. */
export function runningOffers(product: Priced, offers: OfferRule[], timezone: string, now = new Date()): string[] {
  return offers.filter((o) => isRunning(o, now) && offerPrice(product.priceInr, o) < product.priceInr).map((o) => describe(product.priceInr, o, timezone));
}
