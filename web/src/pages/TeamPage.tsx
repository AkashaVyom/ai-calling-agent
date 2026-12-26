import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Confirm, Dialog, Field, Form, Loading, PasswordCard } from '../components/ui';
import { api, type Person } from '../lib/api';
import { useData, useTitle } from '../lib/hooks';
import { useLive, useShopChanges } from '../staff/StaffLive';

const PRESENCE = { online: 'Online', 'on-call': 'On a call', offline: 'Offline' };

export function TeamPage() {
  useTitle('Team');
  const { user } = useLive();
  const isAdmin = user.role === 'ADMIN';
  const { data, error, reload } = useData<{ people: Person[] }>('/shop/team');
  useShopChanges(['team', 'calls'], reload);
  const [adding, setAdding] = useState<{ name: string; email: string; role: 'ADMIN' | 'STAFF' } | null>(null);
  const [managing, setManaging] = useState<Person | null>(null);
  const [asking, setAsking] = useState<'block' | 'reset' | null>(null);
  const [login, setLogin] = useState<{ email: string; password: string } | null>(null);

  const change = async (person: Person, body: Record<string, unknown>) => {
    const { temporaryPassword } = await api<{ temporaryPassword: string | null }>('PATCH', `/shop/team/${person.id}`, { body });
    setManaging(null);
    setAsking(null);
    if (temporaryPassword) setLogin({ email: person.email, password: temporaryPassword });
    await reload();
  };

  return (
    <>
      <div className="page-head"><div><h1>Team</h1><p>Calls ring for everyone who is online. The first person to accept gets the call.</p></div>{isAdmin && <button className="btn primary" onClick={() => setAdding({ name: '', email: '', role: 'STAFF' })}><Plus size={18} />Add person</button>}</div>
      {!data ? <Loading error={error} retry={() => void reload()} /> : (
        <ul className="list">
          {data.people.map((p) => (
            <li key={p.id} className={`item ${p.isActive ? '' : 'off'}`}>
              <div className="grow"><p className="item-title">{p.name}{p.id === user.id && ' (you)'}</p><p className="item-text">{p.role === 'ADMIN' ? 'Admin' : 'Staff'}, {p.email}</p></div>
              <span className="row small" style={{ gap: 8 }}>{p.isActive ? <><span className={`dot ${p.presence}`} />{p.mustChangePassword ? 'Not joined yet' : PRESENCE[p.presence]}</> : 'Blocked'}</span>
              {isAdmin && p.id !== user.id && <button className="btn compact" onClick={() => setManaging(p)} aria-label={`Manage ${p.name}`}>Manage</button>}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <Dialog title="Add person" onClose={() => setAdding(null)}>
          <Form action="Add person" busyText="Adding" onSubmit={async () => {
            const { temporaryPassword } = await api<{ temporaryPassword: string }>('POST', '/shop/team', { body: adding });
            setLogin({ email: adding.email.trim().toLowerCase(), password: temporaryPassword });
            setAdding(null);
            await reload();
          }}>
            <Field label="Name">{(p) => <input {...p} required maxLength={100} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />}</Field>
            <Field label="Email">{(p) => <input {...p} required type="email" value={adding.email} onChange={(e) => setAdding({ ...adding, email: e.target.value })} />}</Field>
            <Field label="What can they do?">{(p) => (
              <select {...p} value={adding.role} onChange={(e) => setAdding({ ...adding, role: e.target.value as 'ADMIN' | 'STAFF' })}>
                <option value="STAFF">Staff: answer calls and requests</option>
                <option value="ADMIN">Admin: also change products, team and settings</option>
              </select>
            )}</Field>
          </Form>
        </Dialog>
      )}
      {managing && !asking && (
        <Dialog title={managing.name} onClose={() => setManaging(null)}>
          {managing.isActive ? (
            <Form action="Save" busyText="Saving" onSubmit={() => change(managing, { role: managing.role })}>
              <Field label="What can they do?">{(p) => (
                <select {...p} value={managing.role} onChange={(e) => setManaging({ ...managing, role: e.target.value as 'ADMIN' | 'STAFF' })}>
                  <option value="STAFF">Staff: answer calls and requests</option>
                  <option value="ADMIN">Admin: also change products, team and settings</option>
                </select>
              )}</Field>
              <div className="row">
                <button type="button" className="btn compact" onClick={() => setAsking('reset')}>Give a new password</button>
                <button type="button" className="btn compact danger-quiet" onClick={() => setAsking('block')}>Block this person</button>
              </div>
            </Form>
          ) : (
            <Form action="Allow again" busyText="Please wait" onSubmit={() => change(managing, { isActive: true })}><p>{managing.name} is blocked and cannot log in.</p></Form>
          )}
        </Dialog>
      )}
      {managing && asking === 'block' && <Confirm title={`Block ${managing.name}?`} action="Block" onClose={() => setAsking(null)} onConfirm={() => change(managing, { isActive: false })}>They are signed out at once and cannot log in. If they are on a call, that call ends. You can allow them again later.</Confirm>}
      {managing && asking === 'reset' && <Confirm title="Give a new password?" action="Create new password" onClose={() => setAsking(null)} onConfirm={() => change(managing, { resetPassword: true })}>{managing.name} is signed out at once, and the old password stops working. If they are on a call, that call ends.</Confirm>}
      {login && <PasswordCard {...login} onClose={() => setLogin(null)} />}
    </>
  );
}
