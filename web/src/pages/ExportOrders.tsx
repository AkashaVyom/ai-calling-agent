import { Download } from 'lucide-react';
import { useState } from 'react';
import { Dialog, Field, Form } from '../components/ui';
import { api, type OrderStage } from '../lib/api';
import { callCode } from '../lib/orderPdf';

interface Row {
  orderNo: number; callId: string; createdAt: string; stage: OrderStage; name: string; phone: string; email: string; handledBy: string; totalInr: number | null;
  items: Array<{ name: string; quantity: number; priceInr: number | null; offerText: string | null }>;
}
const STAGE: Record<OrderStage, string> = { NEW: 'New', CALLED: 'Called', CONFIRMED: 'Confirmed', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };
const day = (d: Date) => new Intl.DateTimeFormat('en-CA').format(d);

/** Quotes every cell. A cell that starts like a formula gets a quote mark first, so Excel never runs what a customer typed. */
export function toCsv(rows: Array<Array<string | number>>): string {
  const cell = (value: string | number) => {
    const text = typeof value === 'number' ? String(value) : /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function ExportOrders() {
  const [form, setForm] = useState<{ from: string; until: string } | null>(null);
  const save = async () => {
    const { orders } = await api<{ orders: Row[] }>('GET', `/shop/orders/export?from=${form!.from}&until=${form!.until}`);
    if (orders.length === 0) throw new Error('There are no orders on these days.');
    const rows: Array<Array<string | number>> = [['Order', 'Date', 'Step', 'Customer', 'Phone', 'Email', 'Product', 'Quantity', 'Price each', 'Amount', 'Offer', 'Order total', 'Handled by', 'Call ID']];
    for (const o of orders) {
      for (const [n, i] of o.items.entries()) {
        rows.push([o.orderNo, new Date(o.createdAt).toLocaleString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }), STAGE[o.stage], o.name, o.phone, o.email, i.name, i.quantity, i.priceInr ?? '', i.priceInr === null ? '' : i.priceInr * i.quantity, i.offerText ?? '', n === 0 ? (o.totalInr ?? '') : '', o.handledBy, callCode(o.callId)]);
      }
    }
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `orders-${form!.from}-to-${form!.until}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setForm(null);
  };
  return (
    <>
      <button className="btn" onClick={() => setForm({ from: day(new Date(Date.now() - 30 * 86_400_000)), until: day(new Date()) })}><Download size={18} strokeWidth={1.7} />Orders as CSV</button>
      {form && (
        <Dialog title="Download orders" onClose={() => setForm(null)}>
          <p>The file has names and phone numbers of your customers. Keep it safe, and share it only when it is needed.</p>
          <Form action="Download CSV" busyText="Getting ready" onSubmit={save}>
            <div className="two">
              <Field label="First day">{(p) => <input {...p} required type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />}</Field>
              <Field label="Last day">{(p) => <input {...p} required type="date" min={form.from} value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} />}</Field>
            </div>
          </Form>
        </Dialog>
      )}
    </>
  );
}
