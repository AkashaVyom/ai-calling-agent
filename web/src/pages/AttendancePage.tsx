import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { Dialog, Empty, Field, Form, Loading } from '../components/ui';
import { api, type AttendanceRow } from '../lib/api';
import { formatWhen } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { useLive, useShopChanges } from '../staff/StaffLive';

const FLAG: Record<string, string> = { near_edge: 'At the edge of the area', out_away: 'Punched out away from the shop', auto_closed: 'Ended by itself at closing time', approved: 'Punched in by the admin', corrected: 'Corrected' };
const thisMonth = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
const forInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function hours(row: AttendanceRow): string {
  const minutes = Math.max(0, Math.round(((row.punchOutAt ? Date.parse(row.punchOutAt) : Date.now()) - Date.parse(row.punchInAt)) / 60_000 - row.breakSec / 60));
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function AttendancePage() {
  useTitle('Attendance');
  const isAdmin = useLive().user.role === 'ADMIN';
  const [month, setMonth] = useState(thisMonth);
  const { data, error, reload } = useData<{ rows: AttendanceRow[] }>(`/shop/attendance?month=${month}`);
  useShopChanges(['team'], reload);
  const [fixing, setFixing] = useState<{ row: AttendanceRow; from: string; to: string; reason: string } | null>(null);
  return (
    <>
      <div className="page-head">
        <div><h1>Attendance</h1><p>{isAdmin ? 'When your staff worked. Only the distance is saved, never the place. Do not work out a salary from this alone, because a phone can give a wrong location.' : 'Your own working hours.'}</p></div>
        <input className="input" style={{ width: 'auto' }} type="month" aria-label="Month" required value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.rows.length === 0 ? <Empty title="Nothing in this month">Punch ins appear here.</Empty>
        : (
          <ul className="list">
            {data.rows.map((r) => (
              <li key={r.id} className="item wrap">
                <div className="grow">
                  <p className="item-title">{r.user.name}</p>
                  <p className="item-text">{formatWhen(r.punchInAt)} to {r.punchOutAt ? time(r.punchOutAt) : r.state === 'BREAK' ? 'now, on a break' : 'now'}{r.distanceM !== null && `. ${r.distanceM} m from the shop`}{FLAG[r.flag] && `. ${FLAG[r.flag]}`}</p>
                  {r.fixes.map((f) => <p className="item-text" key={f.id}>{f.byName} changed it from {formatWhen(f.oldIn)}{f.oldOut ? ` to ${time(f.oldOut)}` : ''}. Reason: {f.reason}</p>)}
                </div>
                <strong className="num">{hours(r)}</strong>
                {isAdmin && <button className="icon-btn" aria-label={`Correct ${r.user.name}`} onClick={() => setFixing({ row: r, from: forInput(r.punchInAt), to: r.punchOutAt ? forInput(r.punchOutAt) : '', reason: '' })}><Pencil size={18} strokeWidth={1.6} /></button>}
              </li>
            ))}
          </ul>
        )}
      {fixing && (
        <Dialog title={`Correct ${fixing.row.user.name}`} onClose={() => setFixing(null)}>
          <Form action="Save correction" busyText="Saving" onSubmit={async () => {
            await api('PATCH', `/shop/attendance/${fixing.row.id}`, { body: { punchInAt: new Date(fixing.from).toISOString(), punchOutAt: fixing.to ? new Date(fixing.to).toISOString() : null, reason: fixing.reason } });
            setFixing(null);
            await reload();
          }}>
            <div className="two">
              <Field label="Punch in">{(p) => <input {...p} required type="datetime-local" value={fixing.from} onChange={(e) => setFixing({ ...fixing, from: e.target.value })} />}</Field>
              <Field label="Punch out">{(p) => <input {...p} required={fixing.row.state === 'FINISHED'} type="datetime-local" value={fixing.to} onChange={(e) => setFixing({ ...fixing, to: e.target.value })} />}</Field>
            </div>
            <Field label="Reason" hint="The old times and this reason stay visible.">{(p) => <input {...p} required maxLength={300} value={fixing.reason} onChange={(e) => setFixing({ ...fixing, reason: e.target.value })} />}</Field>
          </Form>
        </Dialog>
      )}
    </>
  );
}
