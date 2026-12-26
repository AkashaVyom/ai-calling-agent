import { useState } from 'react';
import { Dialog, ErrorNote, Field, Form } from '../components/ui';
import { api, messageOf, type Product, type StockChange } from '../lib/api';
import { formatWhen } from '../lib/format';
import { useData } from '../lib/hooks';

const REASONS = [['corrected', 'I counted the shelf'], ['received', 'New stock came'], ['sold', 'Sold in the shop'], ['returned', 'Customer brought it back'], ['damaged', 'Damaged or lost']] as const;
const SHORT: Record<string, string> = { corrected: 'Counted', received: 'Received', sold: 'Sold', returned: 'Returned', damaged: 'Damaged' };

export function StockDialog({ product, isAdmin, onClose, onSaved }: { product: Product; isAdmin: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { data, error: loadError, reload } = useData<{ changes: StockChange[] }>(`/shop/products/${product.id}/stock`);
  const [now, setNow] = useState({ stock: product.stock, held: product.held });
  const [reason, setReason] = useState<(typeof REASONS)[number][0]>('corrected');
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const counted = now.stock !== null;
  const save = async () => {
    setNow(await api<{ stock: number; held: number }>('POST', `/shop/products/${product.id}/stock`, { body: { reason, quantity: Number(quantity), note } }));
    setQuantity('');
    setNote('');
    await Promise.all([reload(), onSaved()]);
  };
  const stop = async () => {
    setError(null);
    try {
      await api('DELETE', `/shop/products/${product.id}/stock`);
      await onSaved();
      onClose();
    } catch (err) {
      setError(messageOf(err));
    }
  };
  return (
    <Dialog title={product.name} onClose={onClose}>
      {counted
        ? <dl className="figures three"><div><dt>In the shop</dt><dd>{now.stock}</dd></div><div><dt>Kept for orders</dt><dd>{now.held}</dd></div><div><dt>Free to sell</dt><dd>{now.stock! - now.held}</dd></div></dl>
        : <p>This product is not counted yet. Count it once, and Dhwani keeps the number right: confirmed orders keep their pieces, and nobody can sell the last one twice.</p>}
      <Form action={counted ? 'Save change' : 'Start counting'} busyText="Saving" onSubmit={save}>
        <div className="two">
          {counted && <Field label="What happened?">{(p) => <select {...p} value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>{REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>}</Field>}
          <Field label={reason === 'corrected' ? 'How many are there now?' : 'How many?'}>{(p) => <input {...p} required type="number" inputMode="numeric" min={reason === 'corrected' ? 0 : 1} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />}</Field>
        </div>
        <Field label="Note (optional)">{(p) => <input {...p} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </Form>
      <ErrorNote>{error ?? loadError}</ErrorNote>
      {data && data.changes.length > 0 && (
        <div className="preview" tabIndex={0} aria-label="History">
          <table>
            <thead><tr><th>When</th><th>What</th><th>Change</th><th>Left</th><th>Who</th></tr></thead>
            <tbody>{data.changes.map((c) => <tr key={c.id}><td>{formatWhen(c.createdAt)}</td><td>{SHORT[c.reason] ?? c.reason}{c.orderNo && `, order ${c.orderNo}`}{c.note && `. ${c.note}`}</td><td className="num">{c.change > 0 ? `+${c.change}` : c.change}</td><td className="num">{c.stockAfter}</td><td>{c.byName}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {counted && isAdmin && <p><button type="button" className="btn compact" onClick={() => void stop()}>Stop counting this product</button></p>}
    </Dialog>
  );
}
