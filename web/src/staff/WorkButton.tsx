import { Coffee, LogIn, LogOut } from 'lucide-react';
import { useState } from 'react';
import { Dialog, ErrorNote } from '../components/ui';
import { api, messageOf } from '../lib/api';
import { formatWhen } from '../lib/format';
import { useData } from '../lib/hooks';
import { readPlace } from '../lib/place';
import { useLive, useShopChanges } from './StaffLive';

interface Mine { on: boolean; placeSet: boolean; outsideOk: boolean; work: { state: 'WORKING' | 'BREAK'; punchInAt: string; breakStartAt: string | null } | null }

/** Punch in, break and punch out. Shown in the top bar when the shop uses attendance. */
export function WorkButton() {
  const { state } = useLive();
  const { data, reload } = useData<Mine>('/shop/attendance/me');
  useShopChanges(['team'], reload);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!data?.on) return null;
  const work = data.work;
  const act = async (name: string, run: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await run();
      setOpen(false);
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(null);
    await reload();
  };
  const withPlace = (path: string) => async () => api('POST', `/shop/attendance/${path}`, { body: await readPlace() });
  // Punch out must work anywhere, so a missing location is no problem.
  const out = async () => api('POST', '/shop/attendance/out', { body: { place: await readPlace().catch(() => null) } });
  return (
    <>
      <button type="button" className="presence work" onClick={() => { setError(null); setOpen(true); }}>
        <span className={`dot ${work?.state === 'WORKING' ? 'online' : work ? 'break' : ''}`} />{work?.state === 'WORKING' ? 'At work' : work ? 'On a break' : 'Punch in'}
      </button>
      {open && (
        <Dialog title={work?.state === 'WORKING' ? 'You are at work' : work ? 'You are on a break' : 'Start work'} onClose={() => setOpen(false)}>
          <p>{work ? `Since ${formatWhen(work.punchInAt)}. ${work.state === 'WORKING' ? 'Calls can ring for you.' : 'Calls do not ring for you now.'}` : 'We check once that you are at the shop. Only the distance is saved, never the place.'}</p>
          <ErrorNote>{error}</ErrorNote>
          <div className="stack">
            {!work && <button className="btn primary wide" disabled={busy !== null} onClick={() => void act('in', withPlace('in'))}><LogIn size={18} strokeWidth={1.7} />{busy === 'in' ? 'Checking your location' : 'Punch in'}</button>}
            {work?.state === 'WORKING' && <button className="btn wide" disabled={busy !== null || Boolean(state?.activeCall)} onClick={() => void act('break', () => api('POST', '/shop/attendance/break'))}><Coffee size={18} strokeWidth={1.7} />Take a break</button>}
            {work?.state === 'BREAK' && <button className="btn primary wide" disabled={busy !== null} onClick={() => void act('back', withPlace('back'))}><LogIn size={18} strokeWidth={1.7} />{busy === 'back' ? 'Checking your location' : 'Back to work'}</button>}
            {work && <button className="btn wide" disabled={busy !== null || Boolean(state?.activeCall)} onClick={() => void act('out', out)}><LogOut size={18} strokeWidth={1.7} />{busy === 'out' ? 'One moment' : 'Punch out'}</button>}
          </div>
        </Dialog>
      )}
    </>
  );
}
