import { FileSpreadsheet, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Confirm, Dialog, Empty, Field, Form, Loading } from '../components/ui';
import { api, type Offer, type Product } from '../lib/api';
import { formatDay, formatRupees } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { readOffers, SAMPLE_OFFERS, type OfferRow } from '../lib/importProducts';
import { useLive, useShopChanges } from '../staff/StaffLive';
import { ImportDialog, type FileKind } from './ImportDialog';

const OFFER_FILE: FileKind<OfferRow> = {
  title: 'Add offers from Excel', what: 'offers', path: '/shop/offers/import', sample: SAMPLE_OFFERS, sampleName: 'dhwani-offers-sample.csv', read: readOffers,
  help: 'Product, From and Until are a must, and either Offer price or Discount. The product name must be the same as in Products.', note: 'The same offer is never added twice.',
  columns: [['Product', (r) => r.product], ['Offer', (r) => (r.offer.type === 'FIXED_PRICE' ? formatRupees(r.offer.value) : `${r.offer.value}% off`)], ['From quantity', (r) => r.offer.minQty], ['Days', (r) => `${formatDay(r.offer.from)} to ${formatDay(r.offer.until)}`]],
};
const STATE = { now: 'Running', later: 'Starts later', over: 'Over' };
const describe = (o: Offer) => (o.type === 'FIXED_PRICE' ? `${formatRupees(o.value)} instead of ${formatRupees(o.product.priceInr)}` : `${o.value}% off, ${formatRupees(Math.round((o.product.priceInr * (100 - o.value)) / 100))} instead of ${formatRupees(o.product.priceInr)}`);
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());

export function OffersPage() {
  useTitle('Offers');
  const isAdmin = useLive().user.role === 'ADMIN';
  const { data, error, reload } = useData<{ offers: Offer[] }>('/shop/offers');
  const products = useData<{ products: Product[] }>('/shop/products');
  useShopChanges(['products'], reload);
  const [form, setForm] = useState<{ product: string; type: Offer['type']; value: string; minQty: string; from: string; until: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<Offer | null>(null);
  const add = isAdmin && (
    <div className="row">
      <button className="btn" onClick={() => setImporting(true)}><FileSpreadsheet size={18} strokeWidth={1.7} />Add from Excel</button>
      <button className="btn primary" onClick={() => setForm({ product: '', type: 'PERCENT_OFF', value: '', minQty: '1', from: today(), until: today() })}><Plus size={18} />Add offer</button>
    </div>
  );
  const save = async () => {
    const product = products.data?.products.find((p) => p.name.toLowerCase() === form!.product.trim().toLowerCase());
    if (!product) throw new Error('Please choose a product from the list.');
    const { type, value, minQty, from, until } = form!;
    await api('POST', '/shop/offers', { body: { productId: product.id, offer: { type, value, minQty, from, until } } });
    setForm(null);
    await reload();
  };
  return (
    <>
      <div className="page-head"><div><h1>Offers</h1><p>Offers start and end by themselves. The AI, your staff and the order form use the same price. If two offers fit, the customer gets the better one, never both.</p></div>{data && data.offers.length > 0 && add}</div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.offers.length === 0 ? <Empty title="No offers yet" action={add}>{isAdmin ? 'Add an offer, and the AI starts to mention it on the first day.' : 'Your shop admin can add offers.'}</Empty>
        : (
          <ul className="list">
            {data.offers.map((o) => (
              <li key={o.id} className={`item ${o.state === 'over' ? 'off' : ''}`}>
                <div className="grow">
                  <p className="item-title">{o.product.name}</p>
                  <p className="item-text">{describe(o)}{o.minQty > 1 && `, for ${o.minQty} or more`}. {formatDay(o.from)} to {formatDay(o.until)}</p>
                </div>
                <span className={`tag ${o.state}`}>{STATE[o.state]}</span>
                {isAdmin && <button className="icon-btn" aria-label={`Delete offer for ${o.product.name}`} onClick={() => setDeleting(o)}><Trash2 size={18} strokeWidth={1.6} /></button>}
              </li>
            ))}
          </ul>
        )}
      {form && (
        <Dialog title="Add offer" onClose={() => setForm(null)}>
          <Form action="Add offer" busyText="Saving" onSubmit={save}>
            <Field label="Product">{(p) => <input {...p} required list="offer-products" value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} />}</Field>
            <datalist id="offer-products">{products.data?.products.map((p) => <option key={p.id} value={p.name}>{formatRupees(p.priceInr)}</option>)}</datalist>
            <div className="two">
              <Field label="Kind of offer">{(p) => <select {...p} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as Offer['type'] })}><option value="PERCENT_OFF">Percent off</option><option value="FIXED_PRICE">New price in rupees</option></select>}</Field>
              <Field label={form.type === 'PERCENT_OFF' ? 'How many percent?' : 'Price each in rupees'}>{(p) => <input {...p} required type="number" inputMode="numeric" min={1} max={form.type === 'PERCENT_OFF' ? 90 : undefined} step={1} value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />}</Field>
              <Field label="First day">{(p) => <input {...p} required type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />}</Field>
              <Field label="Last day">{(p) => <input {...p} required type="date" min={form.from} value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} />}</Field>
            </div>
            <Field label="Works from this quantity" hint="Use 1 if it is for everyone.">{(p) => <input {...p} required type="number" inputMode="numeric" min={1} step={1} value={form.minQty} onChange={(e) => setForm({ ...form, minQty: e.target.value })} />}</Field>
          </Form>
        </Dialog>
      )}
      {importing && <ImportDialog kind={OFFER_FILE} onClose={() => setImporting(false)} onDone={reload} />}
      {deleting && <Confirm title="Delete this offer?" action="Delete offer" onClose={() => setDeleting(null)} onConfirm={async () => { await api('DELETE', `/shop/offers/${deleting.id}`); setDeleting(null); await reload(); }}>Orders that already have this price keep it.</Confirm>}
    </>
  );
}
