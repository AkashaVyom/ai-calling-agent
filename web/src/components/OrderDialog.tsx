import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, type Product, type ShopRequest } from '../lib/api';
import { formatRupees } from '../lib/format';
import { useData } from '../lib/hooks';
import { callCode } from '../lib/orderPdf';
import { Dialog, Field, Form } from './ui';

interface Line { key: number; name: string; quantity: string; price: string; typed?: boolean }
interface Saved { orderNo: number; email: { email: string | null; verified: boolean; sent: boolean }; emailProblem: string | null; customerSeesPage: boolean }

/** The same rule as on the server: the cheapest running offer that fits the quantity. */
const priceFor = (product: Product, quantity: number) => Math.min(product.priceInr, ...product.offers.filter((o) => quantity >= o.minQty).map((o) => o.priceInr));
let nextKey = 0;
const blank = (): Line => ({ key: (nextKey += 1), name: '', quantity: '1', price: '' });

/** A person writes the order of one call. The call's ID is part of the order and cannot be mixed up. */
export function OrderDialog({ callId, existing, live = false, onClose, onSaved }: { callId: string; existing?: ShopRequest; live?: boolean; onClose: () => void; onSaved?: () => Promise<void> }) {
  const { data } = useData<{ products: Product[] }>('/shop/products');
  const [name, setName] = useState(existing?.name ?? '');
  const [phone, setPhone] = useState(existing?.phone ?? '');
  const [confirmed, setConfirmed] = useState(existing ? existing.stage === 'CONFIRMED' : true);
  const [lines, setLines] = useState<Line[]>(() =>
    existing?.items.length ? existing.items.map((i) => ({ ...blank(), name: i.name, quantity: String(i.quantity), price: i.priceInr === null ? '' : String(i.priceInr), typed: true })) : [blank()]
  );
  const [email, setEmail] = useState(existing?.email?.address ?? '');
  const [saved, setSaved] = useState<Saved | null>(null);
  const alerts = useData<{ emailOn: boolean }>('/shop/alerts');
  const products = data?.products.filter((p) => p.isActive) ?? [];
  const change = (key: number, part: Partial<Line>) => setLines((old) => old.map((l) => (l.key === key ? { ...l, ...part } : l)));
  const find = (value: string) => products.find((p) => p.name.toLowerCase() === value.trim().toLowerCase());
  const choose = (line: Line, value: string) => {
    const product = find(value);
    change(line.key, product ? { name: product.name, price: String(priceFor(product, Number(line.quantity) || 1)), typed: false } : { name: value });
  };
  // A bigger quantity can bring an offer. A price that a person typed is never changed.
  const setQuantity = (line: Line, quantity: string) => {
    const product = find(line.name);
    change(line.key, { quantity, ...(product && !line.typed ? { price: String(priceFor(product, Number(quantity) || 1)) } : {}) });
  };
  const total = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0);
  const soldOut = lines.map((l) => products.find((p) => p.name === l.name && !p.available)?.name).filter(Boolean);
  const short = lines.flatMap((l) => { const p = find(l.name); return p && p.available && p.free !== null && p.free < Number(l.quantity) ? [`${p.name}: ${p.free} free`] : []; });

  if (saved !== null) {
    return (
      <Dialog title={`Order ${saved.orderNo} is saved`} onClose={onClose}>
        {live
          ? <p>The customer sees it on their screen now. Please tell them: “When this call ends, a PDF named Order {saved.orderNo} from our shop will download. It is safe to open, and it is not a bill.”</p>
          : <p>You can find it in Requests.</p>}
        {saved.emailProblem && <div className="note" role="alert">The order is safe, but the email code was not sent. {saved.emailProblem}</div>}
        {!saved.emailProblem && saved.email.sent && (saved.customerSeesPage
          ? <div className="note info">We sent a code to {saved.email.email}. Ask the customer to type it on their screen. Please do not ask them to tell you the code.</div>
          : <div className="note info">We sent a message to {saved.email.email}. The customer opens it and taps “Confirm this email address”. Then the order goes there.</div>)}
        {saved.email.verified && <p>The order details go to {saved.email.email}.</p>}
        <div className="dialog-foot"><button className="btn primary" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={existing ? `Edit order ${existing.orderNo}` : 'Create order'} onClose={onClose}>
      <p className="item-text">For call {callCode(callId)}</p>
      <Form action={existing ? 'Save order' : 'Create order'} busyText="Saving" onSubmit={async () => {
        const answer = await api<Saved>('PUT', `/shop/calls/${callId}/order`, {
          body: { name, phone, confirmed, email, items: lines.map((l) => ({ name: l.name, quantity: Number(l.quantity), priceInr: Number(l.price) })) },
        });
        setSaved(answer);
        await onSaved?.();
      }}>
        <div className="two">
          <Field label="Customer name">{(p) => <input {...p} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Phone number">{(p) => <input {...p} required type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
        </div>
        {alerts.data?.emailOn && <Field label="Customer email (optional)" hint="We send a code first, to be sure that the address is right.">{(p) => <input {...p} type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>}
        <fieldset className="stack" style={{ gap: 14 }}>
          <legend style={{ marginBottom: 8 }}>Products</legend>
          <datalist id="order-products">{products.map((p) => <option key={p.id} value={p.name}>{`${formatRupees(priceFor(p, 1))}${!p.available ? ', out of stock' : p.free !== null ? `, ${p.free} free` : ''}`}</option>)}</datalist>
          {lines.map((l, i) => (
            <div className="order-line" key={l.key}>
              <input className="input" list="order-products" required maxLength={200} placeholder="Choose or type a product" aria-label={`Product ${i + 1}`} value={l.name} onChange={(e) => choose(l, e.target.value)} />
              <label className="small muted">Quantity<input className="input" type="number" inputMode="numeric" required min={1} max={10000} step={1} aria-label={`Quantity of product ${i + 1}`} value={l.quantity} onChange={(e) => setQuantity(l, e.target.value)} /></label>
              <label className="small muted">Price each<input className="input" type="number" inputMode="numeric" required min={0} step={1} aria-label={`Price of product ${i + 1}`} value={l.price} onChange={(e) => change(l.key, { price: e.target.value, typed: true })} /></label>
              <button type="button" className="icon-btn" aria-label={`Remove product ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 size={18} strokeWidth={1.6} /></button>
            </div>
          ))}
          <div className="spread">
            <button type="button" className="btn compact" disabled={lines.length >= 30} onClick={() => setLines([...lines, blank()])}><Plus size={17} />Add another product</button>
            <strong className="num">Total {formatRupees(total)}</strong>
          </div>
        </fieldset>
        {short.length > 0 && <div className="note">{confirmed ? 'There is not enough stock to confirm this order.' : 'Not enough stock now.'} {short.join(', ')}.</div>}
        {soldOut.length > 0 && <div className="note">Out of stock: {soldOut.join(', ')}.</div>}
        <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>The customer said yes to this order</span></label>
      </Form>
    </Dialog>
  );
}
