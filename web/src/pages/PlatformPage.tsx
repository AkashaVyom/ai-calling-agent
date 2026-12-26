import { LogOut, Plus } from 'lucide-react';
import { useState } from 'react';
import { Brand, Confirm, Dialog, Empty, Field, Form, Loading, PasswordCard, ThemeButton } from '../components/ui';
import { api } from '../lib/api';
import { useData, useTitle } from '../lib/hooks';

interface ShopRow {
  id: string; slug: string; name: string; status: 'ACTIVE' | 'PAUSED'; maxDailyCalls: number; people: number; products: number; answers: number; calls30Days: number;
  admin: { name: string; email: string } | null;
}
const EMPTY = { name: '', slug: '', phone: '', adminName: '', adminEmail: '', maxDailyCalls: 50 };
const toSlug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export function PlatformPage({ onLogout }: { onLogout: () => void }) {
  useTitle('Shops');
  const { data, error, reload } = useData<{ shops: ShopRow[]; platformDailyLimit: number }>('/platform/shops');
  const [adding, setAdding] = useState<typeof EMPTY | null>(null);
  const [slugEdited, setSlugEdited] = useState(false);
  const [managing, setManaging] = useState<ShopRow | null>(null);
  const [asking, setAsking] = useState<'pause' | 'reset' | null>(null);
  const [login, setLogin] = useState<{ email: string; password: string } | null>(null);
  const add = <button className="btn primary" onClick={() => { setAdding(EMPTY); setSlugEdited(false); }}><Plus size={18} />Add shop</button>;
  const update = async (body: Record<string, unknown>) => {
    await api('PATCH', `/platform/shops/${managing!.id}`, { body });
    setManaging(null);
    setAsking(null);
    await reload();
  };

  return (
    <>
      <header className="topbar"><div className="topbar-in"><Brand to="/platform" shop="Platform" /><span className="grow" /><ThemeButton /><button className="icon-btn" onClick={onLogout} aria-label="Log out"><LogOut size={20} strokeWidth={1.6} /></button></div></header>
      <main className="page" style={{ margin: '0 auto' }}>
        <div className="page-head"><div><h1>Shops</h1><p>Each shop has its own staff, products, answers and calls. You see how many calls a shop has, not what customers said.</p></div>{data && data.shops.length > 0 && add}</div>
        {!data ? <Loading error={error} retry={() => void reload()} />
          : data.shops.length === 0 ? <Empty title="No shops yet" action={add}>Add the first shop and its admin.</Empty>
          : (
            <ul className="list">
              {data.shops.map((s) => (
                <li key={s.id} className={`item wrap ${s.status === 'PAUSED' ? 'off' : ''}`}>
                  <div className="grow">
                    <p className="item-title">{s.name}{s.status === 'PAUSED' && ' (paused)'}</p>
                    <p className="item-text">{s.people} {s.people === 1 ? 'person' : 'people'}, {s.products} products, {s.answers} answers. {s.calls30Days} calls in 30 days</p>
                    <p className="item-text"><a href={`/call/${s.slug}`} target="_blank" rel="noreferrer">/call/{s.slug}</a></p>
                  </div>
                  <div className="item-actions"><button className="btn compact" onClick={() => setManaging(s)} aria-label={`Manage ${s.name}`}>Manage</button></div>
                </li>
              ))}
            </ul>
          )}
        {data && <p className="small muted" style={{ marginTop: 20 }}>All shops together can take {data.platformDailyLimit} calls a day. This protects your free plans.</p>}
      </main>
      {adding && (
        <Dialog title="Add shop" onClose={() => setAdding(null)}>
          <Form action="Add shop" busyText="Adding" onSubmit={async () => {
            const made = await api<{ temporaryPassword: string; email: string }>('POST', '/platform/shops', { body: adding });
            setAdding(null);
            setLogin({ email: made.email, password: made.temporaryPassword });
            await reload();
          }}>
            <Field label="Shop name">{(p) => <input {...p} required maxLength={120} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value, slug: slugEdited ? adding.slug : toSlug(e.target.value) })} />}</Field>
            <Field label="Link name" hint={`Customers open ${window.location.host}/call/${adding.slug || 'shop-name'}. It cannot be changed later.`}>{(p) => <input {...p} required minLength={3} maxLength={40} value={adding.slug} onChange={(e) => { setSlugEdited(true); setAdding({ ...adding, slug: e.target.value.toLowerCase() }); }} />}</Field>
            <div className="two">
              <Field label="Shop phone">{(p) => <input {...p} required type="tel" maxLength={40} value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} />}</Field>
              <Field label="Calls allowed a day">{(p) => <input {...p} required type="number" min={1} max={5000} value={adding.maxDailyCalls} onChange={(e) => setAdding({ ...adding, maxDailyCalls: Number(e.target.value) })} />}</Field>
              <Field label="Admin name">{(p) => <input {...p} required maxLength={100} value={adding.adminName} onChange={(e) => setAdding({ ...adding, adminName: e.target.value })} />}</Field>
              <Field label="Admin email">{(p) => <input {...p} required type="email" value={adding.adminEmail} onChange={(e) => setAdding({ ...adding, adminEmail: e.target.value })} />}</Field>
            </div>
          </Form>
        </Dialog>
      )}
      {managing && !asking && (
        <Dialog title={managing.name} onClose={() => setManaging(null)}>
          <Form action="Save" busyText="Saving" onSubmit={() => update({ maxDailyCalls: managing.maxDailyCalls })}>
            <p className="muted">{managing.admin ? `Admin: ${managing.admin.name}, ${managing.admin.email}` : 'This shop has no active admin.'}</p>
            <Field label="Calls allowed a day">{(p) => <input {...p} required type="number" min={1} max={5000} value={managing.maxDailyCalls} onChange={(e) => setManaging({ ...managing, maxDailyCalls: Number(e.target.value) })} />}</Field>
            <div className="row">
              {managing.admin && <button type="button" className="btn compact" onClick={() => setAsking('reset')}>Give admin a new password</button>}
              {managing.status === 'ACTIVE'
                ? <button type="button" className="btn compact danger-quiet" onClick={() => setAsking('pause')}>Pause calls</button>
                : <button type="button" className="btn compact" onClick={() => void update({ status: 'ACTIVE' })}>Start calls again</button>}
            </div>
          </Form>
        </Dialog>
      )}
      {managing && asking === 'pause' && <Confirm title={`Pause ${managing.name}?`} action="Pause calls" onClose={() => setAsking(null)} onConfirm={() => update({ status: 'PAUSED' })}>New customers cannot call this shop until you start it again. Its staff can still log in, and nothing is deleted.</Confirm>}
      {managing && asking === 'reset' && (
        <Confirm title="Give the admin a new password?" action="Create new password" onClose={() => setAsking(null)} onConfirm={async () => {
          const made = await api<{ temporaryPassword: string; email: string }>('POST', `/platform/shops/${managing.id}/reset-admin`);
          setManaging(null);
          setAsking(null);
          setLogin({ email: made.email, password: made.temporaryPassword });
        }}>{managing.admin?.name} is signed out at once, and the old password stops working.</Confirm>
      )}
      {login && <PasswordCard {...login} onClose={() => setLogin(null)} />}
    </>
  );
}
