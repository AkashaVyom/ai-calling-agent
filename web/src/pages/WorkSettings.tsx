import { useState } from 'react';
import { ErrorNote } from '../components/ui';
import { api, messageOf, type ShopSettings } from '../lib/api';
import { useData } from '../lib/hooks';
import { readPlace } from '../lib/place';

/** Runs one button at a time and shows its result. */
function useAction(onChange: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone((await work()) ?? null);
      await onChange();
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };
  return { busy, error, done, run };
}

export function AlertSettings({ group, onChange }: { group: string | null; onChange: () => Promise<void> }) {
  const { data } = useData<{ emailOn: boolean; telegramOn: boolean; lastProblem: { channel: string } | null }>('/shop/alerts');
  const { busy, error, done, run } = useAction(onChange);
  const [link, setLink] = useState<string | null>(null);
  if (!data) return null;
  return (
    <section className="section stack">
      <h2>Telegram group</h2>
      {data.lastProblem && <div className="note">An alert by {data.lastProblem.channel === 'email' ? 'email' : 'Telegram'} could not be sent in the last 2 days. Please check the address or the group.</div>}
      {!data.emailOn && <p className="muted">Emails are not set up on the server yet, so only Telegram alerts can be sent.</p>}
      {!data.telegramOn ? <p className="muted">Telegram is not set up on the server yet. Please contact AkashaVyom Labs.</p>
        : group ? <div className="spread"><p>Alerts go to <strong>{group}</strong>. They never show a customer's name or number.</p><button className="btn compact" disabled={busy} onClick={() => void run(async () => { await api('DELETE', '/shop/telegram'); })}>Disconnect</button></div>
        : (
          <>
            <ol className="numbered">
              <li>Tap “Add the bot” and choose your staff group in Telegram.</li>
              <li>Come back here and tap “Check”.</li>
            </ol>
            <div className="row">
              {link ? <a className="btn" href={link} target="_blank" rel="noreferrer">Add the bot</a> : <button className="btn" disabled={busy} onClick={() => void run(async () => { setLink((await api<{ url: string }>('POST', '/shop/telegram/link')).url); })}>Get the link</button>}
              <button className="btn primary" disabled={busy || !link} onClick={() => void run(async () => `Connected to ${(await api<{ name: string }>('POST', '/shop/telegram/check')).name}`)}>{busy ? 'Checking' : 'Check'}</button>
            </div>
          </>
        )}
      <ErrorNote>{error}</ErrorNote>
      {done && <p role="status">{done}</p>}
    </section>
  );
}

export function AttendanceSettings({ shop, onChange }: { shop: ShopSettings; onChange: () => Promise<void> }) {
  const { busy, error, done, run } = useAction(onChange);
  const setPlace = () => run(async () => `Saved. The position is exact to about ${(await api<{ accuracy: number }>('PUT', '/shop/place', { body: await readPlace() })).accuracy} m.`);
  return (
    <section className="section stack">
      <h2>Attendance</h2>
      <p className="muted">Staff punch in at the shop, and only people at work get calls. The phone's location is checked once, and only the distance is saved. Please tell your staff before you turn this on.</p>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void setPlace()}>{busy ? 'One moment' : shop.placeSet ? 'Set the shop position again' : 'I am in the shop. Set its position'}</button>
        {shop.placeSet && <span className="muted">Position is set. Area {shop.radiusM} m.</span>}
      </div>
      <label className="check"><input type="checkbox" checked={shop.attendanceOn} disabled={busy || !shop.placeSet} onChange={(e) => { const on = e.target.checked; void run(async () => { await api('PUT', '/shop/attendance-switch', { body: { on } }); }); }} /><span><strong>Use attendance</strong><br /><span className="muted small">{shop.placeSet ? 'Everyone who is not punched in goes offline now. In Team you can let the owner take calls outside.' : 'Set the shop position first.'}</span></span></label>
      <ErrorNote>{error}</ErrorNote>
      {done && <p role="status">{done}</p>}
    </section>
  );
}
