import { Bot, ChevronLeft, Phone, PhoneMissed, Trash2, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Confirm, Empty, ErrorNote, Loading } from '../components/ui';
import { api, messageOf, type CallDetail, type CallSummary } from '../lib/api';
import { describeCall, formatClock, formatWhen, type Tone } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { Link, navigate } from '../lib/router';
import { useLive, useShopChanges } from '../staff/StaffLive';
import { RequestRow } from './RequestsPage';

const ICON = { staff: UserRound, ai: Bot, missed: PhoneMissed, live: Phone };
function Mark({ tone }: { tone: Tone }) {
  const Icon = ICON[tone];
  return <span className={`mark ${tone}`} aria-hidden="true"><Icon size={19} strokeWidth={1.6} /></span>;
}
const length = (c: CallSummary) => (c.answeredAt && c.endedAt ? formatClock((Date.parse(c.endedAt) - Date.parse(c.answeredAt)) / 1000) : '');

const FILTERS = [['all', 'All'], ['staff', 'Staff'], ['ai', 'AI'], ['missed', 'Not answered']] as const;

export function CallsPage() {
  useTitle('Calls');
  const [show, setShow] = useState<(typeof FILTERS)[number][0]>('all');
  const [older, setOlder] = useState<{ calls: CallSummary[]; hasMore: boolean } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, error, reload } = useData<{ calls: CallSummary[]; hasMore: boolean }>(`/shop/calls?show=${show}`);
  useShopChanges(['calls', 'requests'], reload);
  useEffect(() => setOlder(null), [show]);

  // Newer calls can push some of the first page into the older list, so show each call once.
  const first = data?.calls ?? [];
  const known = new Set(first.map((c) => c.id));
  const calls = [...first, ...(older?.calls ?? []).filter((c) => !known.has(c.id))];
  const hasMore = older ? older.hasMore : data?.hasMore;
  const loadMore = async () => {
    setBusy(true);
    setMoreError(null);
    try {
      const next = await api<{ calls: CallSummary[]; hasMore: boolean }>('GET', `/shop/calls?show=${show}&before=${calls.at(-1)!.id}`);
      setOlder({ calls: [...calls, ...next.calls], hasMore: next.hasMore });
    } catch (err) {
      setMoreError(messageOf(err));
    }
    setBusy(false);
  };

  return (
    <>
      <div className="page-head"><div><h1>Calls</h1><p>Open an AI call to read what was said. Calls with your staff are never recorded or saved as text.</p></div></div>
      <div className="tabs">{FILTERS.map(([id, label]) => <button key={id} aria-pressed={show === id} onClick={() => setShow(id)}>{label}</button>)}</div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : calls.length === 0 ? <Empty title="No calls here yet">Calls from your website appear here by themselves.</Empty>
        : (
          <ul className="list" style={{ borderTop: 0 }}>
            {calls.map((c) => {
              const { label, detail, tone } = describeCall(c);
              return (
                <li key={c.id}>
                  <Link className="item" to={`/app/calls/${c.id}`}>
                    <Mark tone={tone} />
                    <div className="grow">
                      <p className="item-title">{label}</p>
                      <p className="item-text">{[c.customerName, detail, c._count.requests > 0 && (c._count.requests === 1 ? 'Left a request' : `Left ${c._count.requests} requests`)].filter(Boolean).join('. ')}</p>
                    </div>
                    <div className="item-side"><p>{formatWhen(c.createdAt)}</p><p className="num">{length(c)}</p></div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      <ErrorNote>{moreError}</ErrorNote>
      {data && hasMore && <p style={{ textAlign: 'center', marginTop: 24 }}><button className="btn" disabled={busy} onClick={() => void loadMore()}>{busy ? 'Loading' : 'Show older calls'}</button></p>}
    </>
  );
}

export function CallDetailPage({ id }: { id: string }) {
  useTitle('Call');
  const { user } = useLive();
  const [asking, setAsking] = useState(false);
  const { data, error, reload } = useData<{ call: CallDetail }>(`/shop/calls/${id}`);
  useShopChanges(['calls', 'requests'], reload);
  const back = <Link to="/app/calls" className="btn compact" style={{ marginBottom: 24 }}><ChevronLeft size={17} />All calls</Link>;
  if (!data) return <>{back}<Loading error={error} retry={() => void reload()} /></>;
  const call = data.call;
  const { label, detail, tone } = describeCall(call);
  return (
    <>
      {back}
      <div className="page-head">
        <div className="row"><Mark tone={tone} /><div><h1>{label}</h1><p>{[call.customerName, formatWhen(call.createdAt), length(call) && `${length(call)} long`, detail].filter(Boolean).join('. ')}</p></div></div>
        {user.role === 'ADMIN' && tone !== 'live' && <button className="btn compact danger-quiet" onClick={() => setAsking(true)}><Trash2 size={17} strokeWidth={1.6} />Delete</button>}
      </div>
      {call.requests.length > 0 && <section style={{ marginBottom: 40 }}><h2 style={{ marginBottom: 14 }}>Requests from this call</h2><ul className="list">{call.requests.map((r) => <RequestRow key={r.id} request={r} onDone={reload} showCall={false} />)}</ul></section>}
      <h2 style={{ marginBottom: 18 }}>What was said</h2>
      {call.transcript.length > 0 ? (
        <ul className="talk">
          {call.transcript.map((line) => (
            <li key={line.id} className={line.role}>
              <p className="who">{line.role === 'ai' ? 'AI assistant' : 'Customer'}{line.latencyMs !== null && `, answered in ${(line.latencyMs / 1000).toFixed(1)} s`}</p>
              <p className="bubble">{line.text}</p>
            </li>
          ))}
        </ul>
      ) : <p className="muted">{call.handledByAi ? 'No words were saved from this AI call.' : call.answeredBy ? 'Calls with staff are never saved as text.' : 'Nobody spoke on this call.'}</p>}
      {asking && (
        <Confirm title="Delete this call?" action="Delete call" onClose={() => setAsking(false)}
          onConfirm={async () => { await api('DELETE', `/shop/calls/${id}`); navigate('/app/calls', true); }}>
          The words and requests from this call are deleted too. You cannot undo this.
        </Confirm>
      )}
    </>
  );
}
