import { MessageSquareText, Phone, ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import { Empty, Loading } from '../components/ui';
import { api, messageOf, type ShopRequest } from '../lib/api';
import { formatWhen } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { Link } from '../lib/router';
import { useShopChanges } from '../staff/StaffLive';

export function RequestRow({ request: r, onDone, showCall = true }: { request: ShopRequest; onDone: () => Promise<void>; showCall?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/shop/requests/${r.id}`, { body: { status: r.status === 'OPEN' ? 'DONE' : 'OPEN' } });
      await onDone();
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };
  const order = r.type === 'ORDER';
  return (
    <li>
      <div className="item wrap">
        <span className={`mark ${r.type === 'CALLBACK' ? 'staff' : 'ai'}`} aria-hidden="true">{order ? <ShoppingBag size={19} strokeWidth={1.6} /> : <MessageSquareText size={19} strokeWidth={1.6} />}</span>
        <div className="grow">
          <p className="item-title">{order ? `Order request: ${r.quantity ?? 1} × ${r.item}` : r.message}</p>
          <p className="item-text">
            {r.name}{r.phone && <>, <a href={`tel:${r.phone}`}>{r.phone}</a></>}. {formatWhen(r.createdAt)}
            {r.type === 'MESSAGE' ? ', told to AI' : order ? ', taken by AI. Not confirmed yet' : ''}
            {r.status === 'DONE' && r.handledBy && `. Done by ${r.handledBy.name}`}
          </p>
          {error && <p className="small" style={{ color: 'var(--bad)' }} role="alert">{error}</p>}
        </div>
        <div className="item-actions">
          {showCall && <Link className="btn compact" to={`/app/calls/${r.callId}`}><Phone size={16} strokeWidth={1.6} />See call</Link>}
          <button className="btn compact" disabled={busy} onClick={() => void change()}>{r.status === 'OPEN' ? 'Mark done' : 'Open again'}</button>
        </div>
      </div>
    </li>
  );
}

export function RequestsPage() {
  useTitle('Requests');
  const [status, setStatus] = useState<'OPEN' | 'DONE'>('OPEN');
  const { data, error, reload } = useData<{ requests: ShopRequest[] }>(`/shop/requests?status=${status}`);
  useShopChanges(['requests'], reload);
  return (
    <>
      <div className="page-head"><div><h1>Requests</h1><p>Orders and messages that need your answer. The AI never confirms an order. Call the customer back, then mark it done.</p></div></div>
      <div className="tabs">
        <button aria-pressed={status === 'OPEN'} onClick={() => setStatus('OPEN')}>Open</button>
        <button aria-pressed={status === 'DONE'} onClick={() => setStatus('DONE')}>Done</button>
      </div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.requests.length === 0 ? <Empty title={status === 'OPEN' ? 'Nothing is waiting' : 'Nothing is done yet'}>{status === 'OPEN' ? 'New orders and messages appear here by themselves.' : 'Requests you mark as done move here.'}</Empty>
        : <ul className="list" style={{ borderTop: 0 }}>{data.requests.map((r) => <RequestRow key={r.id} request={r} onDone={reload} />)}</ul>}
    </>
  );
}
