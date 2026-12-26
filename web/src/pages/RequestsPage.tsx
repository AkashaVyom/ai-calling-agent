import { Download, MessageSquareText, Phone, ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import { Empty, Loading } from '../components/ui';
import { api, messageOf, type OrderStage, type ShopRequest } from '../lib/api';
import { formatRupees, formatWhen } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { callCode, downloadOrderPdf, type OrderSummary } from '../lib/orderPdf';
import { Link } from '../lib/router';
import { useLive, useShopChanges } from '../staff/StaffLive';
import { ExportOrders } from './ExportOrders';

const STAGES: Array<[OrderStage, string]> = [['NEW', 'New'], ['CALLED', 'Called'], ['CONFIRMED', 'Confirmed'], ['DELIVERED', 'Delivered'], ['CANCELLED', 'Cancelled']];

export function RequestRow({ request: r, onDone, showCall = true }: { request: ShopRequest; onDone: () => Promise<void>; showCall?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (body: { stage: OrderStage } | { status: 'OPEN' | 'DONE' } | { take: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/shop/requests/${r.id}`, { body });
      await onDone();
    } catch (err) {
      setError(messageOf(err));
      await onDone().catch(() => {});
    }
    setBusy(false);
  };
  const { user } = useLive();
  const order = r.type === 'ORDER';
  const savePdf = async () => {
    setError(null);
    try {
      await downloadOrderPdf((await api<{ order: OrderSummary }>('GET', `/shop/requests/${r.id}/receipt`)).order);
    } catch (err) {
      setError(messageOf(err));
    }
  };
  const who = <>{r.name}{r.phone && <>, <a href={`tel:${r.phone}`}>{r.phone}</a></>}. {formatWhen(r.createdAt)}</>;
  const seeCall = showCall && <Link className="btn compact" to={`/app/calls/${r.callId}`}><Phone size={16} strokeWidth={1.6} />See call</Link>;
  const problem = error && <p className="small" style={{ color: 'var(--bad)' }} role="alert">{error}</p>;

  if (order) {
    const noPrice = r.items.some((i) => i.priceInr === null);
    return (
      <li className="order">
        <div className="order-head">
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <span className="mark ai" aria-hidden="true"><ShoppingBag size={19} strokeWidth={1.6} /></span>
            <div>
              <p className="item-title">Order {r.orderNo} {r.bulk && <span className="tag bulk">Bulk</span>} <span className="item-text" style={{ fontWeight: 400 }}>Call {callCode(r.callId)}</span></p>
              <p className="item-text">{who}{r.handledBy && r.stage !== 'NEW' && `. Last changed by ${r.handledBy.name}`}</p>
              {r.email && <p className="item-text">{r.email.address}, {!r.email.verified ? 'email not verified' : { none: 'email verified', waiting: 'email verified, sending', sent: 'email sent', failed: 'email verified, but it could not be sent' }[r.email.state]}</p>}
            </div>
          </div>
          <div className="item-actions">
            {seeCall}
            <button className="btn compact" aria-label={`Download PDF of order ${r.orderNo}`} onClick={() => void savePdf()}><Download size={16} strokeWidth={1.7} />PDF</button>
            <select className={`input stage-select ${r.stage}`} aria-label={`Step of order ${r.orderNo}`} disabled={busy} value={r.stage ?? 'NEW'} onChange={(e) => void change({ stage: e.target.value as OrderStage })}>
              {STAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        </div>
        <table className="order-items">
          <tbody>
            {r.items.map((i) => (
              <tr key={i.id}><td>{i.quantity} × {i.name}{i.offerText && <span className="offer-text">{i.offerText}</span>}</td><td>{i.priceInr === null ? <span className="muted">Price not saved</span> : <>{i.quantity > 1 && <span className="muted">{formatRupees(i.priceInr)} each </span>}{formatRupees(i.priceInr * i.quantity)}</>}</td></tr>
            ))}
          </tbody>
          {!noPrice && r.totalInr !== null && <tfoot><tr><th scope="row">Total</th><td>{formatRupees(r.totalInr)}</td></tr></tfoot>}
        </table>
        {problem}
      </li>
    );
  }
  return (
    <li>
      <div className="item wrap">
        <span className={`mark ${r.type === 'CALLBACK' ? 'staff' : 'ai'}`} aria-hidden="true"><MessageSquareText size={19} strokeWidth={1.6} /></span>
        <div className="grow">
          <p className="item-title">{r.message}</p>
          <p className="item-text">{who}{r.type === 'MESSAGE' && ', told to AI'}{r.status === 'DONE' && r.handledBy && `. Done by ${r.handledBy.name}`}{r.status === 'OPEN' && r.handledBy && `. ${r.handledById === user.id ? 'You have' : `${r.handledBy.name} has`} it`}</p>
          {problem}
        </div>
        <div className="item-actions">
          {seeCall}
          {r.status === 'OPEN' && !r.handledById && <button className="btn compact" disabled={busy} onClick={() => void change({ take: true })}>I will do it</button>}
          {r.status === 'OPEN' && r.handledById === user.id && <button className="btn compact" disabled={busy} onClick={() => void change({ take: false })}>Give back</button>}
          <button className="btn compact" disabled={busy} onClick={() => void change({ status: r.status === 'OPEN' ? 'DONE' : 'OPEN' })}>{r.status === 'OPEN' ? 'Mark done' : 'Open again'}</button>
        </div>
      </div>
    </li>
  );
}

export function RequestsPage() {
  useTitle('Requests');
  const isAdmin = useLive().user.role === 'ADMIN';
  const [status, setStatus] = useState<'OPEN' | 'DONE'>('OPEN');
  const { data, error, reload } = useData<{ requests: ShopRequest[] }>(`/shop/requests?status=${status}`);
  useShopChanges(['requests'], reload);
  return (
    <>
      <div className="page-head"><div><h1>Requests</h1><p>The AI never confirms an order. Call the customer, then change the step. Delivered and cancelled orders move to Finished.</p></div>{isAdmin && <ExportOrders />}</div>
      <div className="tabs">
        <button aria-pressed={status === 'OPEN'} onClick={() => setStatus('OPEN')}>Open</button>
        <button aria-pressed={status === 'DONE'} onClick={() => setStatus('DONE')}>Finished</button>
      </div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.requests.length === 0 ? <Empty title={status === 'OPEN' ? 'Nothing is waiting' : 'Nothing is finished yet'}>{status === 'OPEN' ? 'New orders and messages appear here by themselves.' : 'Delivered and cancelled orders, and messages you finish, move here.'}</Empty>
        : <ul className="list" style={{ borderTop: 0 }}>{data.requests.map((r) => <RequestRow key={r.id} request={r} onDone={reload} />)}</ul>}
    </>
  );
}
