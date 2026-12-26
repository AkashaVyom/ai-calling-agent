import { Phone, Plus, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Dialog, Empty, Field, Form, Loading } from '../components/ui';
import { api, messageOf, type Ticket } from '../lib/api';
import { formatWhen } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { Link } from '../lib/router';
import { useLive, useShopChanges } from '../staff/StaffLive';

const STATUS = { OPEN: 'New', CLAIMED: 'Being solved', WAITING_CUSTOMER: 'Waiting for customer', SOLVED: 'Solved' };
type Step = 'claim' | 'waiting' | 'back' | 'solve' | 'reopen';

export function TicketsPage() {
  useTitle('Tickets');
  const { user } = useLive();
  const [show, setShow] = useState<'open' | 'solved'>('open');
  const { data, error, reload } = useData<{ tickets: Ticket[] }>(`/shop/tickets?show=${show}`);
  useShopChanges(['tickets'], reload);
  const [adding, setAdding] = useState<{ id: string; name: string; phone: string; problem: string } | null>(null);
  const [solving, setSolving] = useState<{ ticket: Ticket; note: string } | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const step = async (ticket: Ticket, name: Step, note?: string) => {
    await api('PATCH', `/shop/tickets/${ticket.id}`, { body: { step: name, note } });
    await reload();
  };
  const press = async (ticket: Ticket, name: Step) => {
    setBusy(true);
    setProblem(null);
    await step(ticket, name).catch(async (err) => { setProblem({ id: ticket.id, text: messageOf(err) }); await reload(); });
    setBusy(false);
  };
  return (
    <>
      <div className="page-head"><div><h1>Tickets</h1><p>Complaints, repairs and problems. The AI can open a ticket, but only a person can solve it.</p></div><button className="btn primary" onClick={() => setAdding({ id: Math.random().toString(36).slice(2) + Date.now().toString(36), name: '', phone: '', problem: '' })}><Plus size={18} />Add ticket</button></div>
      <div className="tabs"><button aria-pressed={show === 'open'} onClick={() => setShow('open')}>Open</button><button aria-pressed={show === 'solved'} onClick={() => setShow('solved')}>Solved</button></div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.tickets.length === 0 ? <Empty title={show === 'open' ? 'No open tickets' : 'Nothing is solved yet'}>{show === 'open' ? 'When a customer reports a problem, it appears here with a number.' : 'Solved tickets move here.'}</Empty>
        : (
          <ul className="list" style={{ borderTop: 0 }}>
            {data.tickets.map((t) => {
              const late = t.status !== 'SOLVED' && Date.parse(t.dueAt) < Date.now();
              const mine = t.owner?.id === user.id;
              return (
                <li key={t.id} className="order">
                  <div className="order-head">
                    <div className="row nowrap">
                      <span className="mark ai" aria-hidden="true"><Wrench size={19} strokeWidth={1.6} /></span>
                      <div>
                        <p className="item-title">Ticket {t.number} <span className={`tag ${late ? 'late' : t.status}`}>{late ? 'Late' : STATUS[t.status]}</span></p>
                        <p className="item-text">{t.name}, <a href={`tel:${t.phone}`}>{t.phone}</a>. {formatWhen(t.createdAt)}{t.owner && `. ${mine ? 'You have' : `${t.owner.name} has`} it`}{t.status !== 'SOLVED' && `. Solve by ${formatWhen(t.dueAt)}`}</p>
                      </div>
                    </div>
                    <div className="item-actions">
                      {t.callId && <Link className="btn compact" to={`/app/calls/${t.callId}`}><Phone size={16} strokeWidth={1.6} />See call</Link>}
                      {t.status === 'OPEN' && <button className="btn compact" disabled={busy} onClick={() => void press(t, 'claim')}>I will do it</button>}
                      {t.status === 'CLAIMED' && <button className="btn compact" disabled={busy} onClick={() => void press(t, 'waiting')}>Waiting for customer</button>}
                      {(t.status === 'CLAIMED' || t.status === 'WAITING_CUSTOMER') && <button className="btn compact" disabled={busy} onClick={() => void press(t, 'back')}>Give back</button>}
                      {t.status !== 'SOLVED' ? <button className="btn compact" onClick={() => setSolving({ ticket: t, note: '' })}>Solved</button> : <button className="btn compact" disabled={busy} onClick={() => void press(t, 'reopen')}>Open again</button>}
                    </div>
                  </div>
                  <p style={{ marginTop: 12 }}>{t.problem}</p>
                  {t.solvedNote && <p className="item-text" style={{ marginTop: 6 }}>Solved by {t.solvedBy}, {formatWhen(t.solvedAt!)}: {t.solvedNote}</p>}
                  {problem?.id === t.id && <p className="small" role="alert" style={{ color: 'var(--bad)' }}>{problem.text}</p>}
                </li>
              );
            })}
          </ul>
        )}
      {adding && (
        <Dialog title="Add ticket" onClose={() => setAdding(null)}>
          <Form action="Add ticket" busyText="Saving" onSubmit={async () => { await api('POST', '/shop/tickets', { body: adding }); setAdding(null); await reload(); }}>
            <div className="two">
              <Field label="Customer name">{(p) => <input {...p} required maxLength={100} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />}</Field>
              <Field label="Phone number">{(p) => <input {...p} required type="tel" value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} />}</Field>
            </div>
            <Field label="What is the problem?">{(p) => <textarea {...p} required maxLength={1000} value={adding.problem} onChange={(e) => setAdding({ ...adding, problem: e.target.value })} />}</Field>
          </Form>
        </Dialog>
      )}
      {solving && (
        <Dialog title={`Solve ticket ${solving.ticket.number}`} onClose={() => setSolving(null)}>
          <Form action="Mark solved" busyText="Saving" onSubmit={async () => { await step(solving.ticket, 'solve', solving.note); setSolving(null); }}>
            <Field label="How did you solve it?">{(p) => <textarea {...p} required maxLength={1000} value={solving.note} onChange={(e) => setSolving({ ...solving, note: e.target.value })} />}</Field>
          </Form>
        </Dialog>
      )}
    </>
  );
}
