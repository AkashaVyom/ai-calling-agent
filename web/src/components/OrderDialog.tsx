import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, type Product, type ShopRequest } from '../lib/api';
import { formatRupees } from '../lib/format';
import { useData } from '../lib/hooks';
import { callCode } from '../lib/orderPdf';
import { Dialog, Field, Form } from './ui';

interface Line { key: number; name: string; quantity: string; price: string }
let nextKey = 0;
const blank = (): Line => ({ key: (nextKey += 1), name: '', quantity: '1', price: '' });

/** A person writes the order of one call. The call's ID is part of the order and cannot be mixed up. */
export function OrderDialog({ callId, existing, live = false, onClose, onSaved }: { callId: string; existing?: ShopRequest; live?: boolean; onClose: () => void; onSaved?: () => Promise<void> }) {
  const { data } = useData<{ products: Product[] }>('/shop/products');
  const [name, setName] = useState(existing?.name ?? '');
  const [phone, setPhone] = useState(existing?.phone ?? '');
  const [confirmed, setConfirmed] = useState(existing ? existing.stage === 'CONFIRMED' : true);
  const [lines, setLines] = useState<Line[]>(() =>
    existing?.items.length ? existing.items.map((i) => ({ ...blank(), name: i.name, quantity: String(i.quantity), price: i.priceInr === null ? '' : String(i.priceInr) })) : [blank()]
  );
  const [saved, setSaved] = useState<number | null>(null);
  const products = data?.products.filter((p) => p.isActive) ?? [];
  const change = (key: number, part: Partial<Line>) => setLines((old) => old.map((l) => (l.key === key ? { ...l, ...part } : l)));
  const choose = (key: number, value: string) => {
    const product = products.find((p) => p.name.toLowerCase() === value.trim().toLowerCase());
    change(key, product ? { name: product.name, price: String(product.priceInr) } : { name: value });
  };
  const total = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0);
  const soldOut = lines.map((l) => products.find((p) => p.name === l.name && !p.inStock)?.name).filter(Boolean);

  if (saved !== null) {
    return (
      <Dialog title={`Order ${saved} is saved`} onClose={onClose}>
        {live
          ? <p>The customer sees it on their screen now. Please tell them: “When this call ends, a PDF named Order {saved} from our shop will download. It is safe to open, and it is not a bill.”</p>
          : <p>You can find it in Requests.</p>}
        <div className="dialog-foot"><button className="btn primary" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={existing ? `Edit order ${existing.orderNo}` : 'Create order'} onClose={onClose}>
      <p className="item-text">For call {callCode(callId)}</p>
      <Form action={existing ? 'Save order' : 'Create order'} busyText="Saving" onSubmit={async () => {
        const { orderNo } = await api<{ orderNo: number }>('PUT', `/shop/calls/${callId}/order`, {
          body: { name, phone, confirmed, items: lines.map((l) => ({ name: l.name, quantity: Number(l.quantity), priceInr: Number(l.price) })) },
        });
        setSaved(orderNo);
        await onSaved?.();
      }}>
        <div className="two">
          <Field label="Customer name">{(p) => <input {...p} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Phone number">{(p) => <input {...p} required type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
        </div>
        <fieldset className="stack" style={{ gap: 14 }}>
          <legend style={{ marginBottom: 8 }}>Products</legend>
          <datalist id="order-products">{products.map((p) => <option key={p.id} value={p.name}>{`${formatRupees(p.priceInr)}${p.inStock ? '' : ', out of stock'}`}</option>)}</datalist>
          {lines.map((l, i) => (
            <div className="order-line" key={l.key}>
              <input className="input" list="order-products" required maxLength={200} placeholder="Choose or type a product" aria-label={`Product ${i + 1}`} value={l.name} onChange={(e) => choose(l.key, e.target.value)} />
              <label className="small muted">Quantity<input className="input" type="number" inputMode="numeric" required min={1} max={10000} step={1} aria-label={`Quantity of product ${i + 1}`} value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} /></label>
              <label className="small muted">Price each<input className="input" type="number" inputMode="numeric" required min={0} step={1} aria-label={`Price of product ${i + 1}`} value={l.price} onChange={(e) => change(l.key, { price: e.target.value })} /></label>
              <button type="button" className="icon-btn" aria-label={`Remove product ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 size={18} strokeWidth={1.6} /></button>
            </div>
          ))}
          <div className="spread">
            <button type="button" className="btn compact" disabled={lines.length >= 30} onClick={() => setLines([...lines, blank()])}><Plus size={17} />Add another product</button>
            <strong className="num">Total {formatRupees(total)}</strong>
          </div>
        </fieldset>
        {soldOut.length > 0 && <div className="note">Marked as out of stock: {soldOut.join(', ')}.</div>}
        <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>The customer said yes to this order</span></label>
      </Form>
    </Dialog>
  );
}
