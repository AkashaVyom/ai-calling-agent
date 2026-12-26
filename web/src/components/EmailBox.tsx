import { CheckCircle2, Mail } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api, messageOf, type EmailState } from '../lib/api';

/** The customer types their own address and the code. Neither has to be said aloud. */
export function EmailBox({ call, state, shopName, ended }: { call: { callId: string; key: string }; state: EmailState | null; shopName: string; ended: boolean }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);

  useEffect(() => { if (state?.ask) setOpen(true); }, [state?.ask]);
  useEffect(() => { if (state?.suggested) setEmail(state.suggested); }, [state?.suggested]);

  if (state?.verified) {
    return <p className="email-box done" role="status"><CheckCircle2 size={19} strokeWidth={1.7} /><span>Your email <strong>{state.email}</strong> is confirmed. {ended ? 'We are sending your order there.' : 'Your order goes there when the call ends.'}</span></p>;
  }
  const waiting = Boolean(state?.sent) && !changing;
  if (!open && !waiting) return <div className="email-box"><button type="button" className="btn wide" onClick={() => setOpen(true)}><Mail size={18} strokeWidth={1.7} />Get this order by email</button></div>;

  const send = async (path: string, body: Record<string, string>, after: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await api('POST', `/calls/${call.callId}/${path}`, { callKey: call.key, body });
      after();
    } catch (err) {
      setProblem(messageOf(err));
    }
    setBusy(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (waiting) void send('email/verify', { code }, () => {});
    else void send('email', { email }, () => { setChanging(false); setCode(''); });
  };
  return (
    <form className="email-box" onSubmit={submit}>
      {waiting ? (
        <>
          <label htmlFor="email-code">Type the 6-digit code we sent to {state!.email}</label>
          <p className="small muted">Please do not say the code aloud. Look in spam if you do not see it.</p>
          <div className="row nowrap">
            <input id="email-code" className="input code-input" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn primary" disabled={busy}>{busy ? 'Checking' : 'Confirm'}</button>
          </div>
          <div className="row">
            <button type="button" className="btn compact" disabled={busy} onClick={() => void send('email', { email: state!.email! }, () => setCode(''))}>Send a new code</button>
            <button type="button" className="btn compact" onClick={() => { setChanging(true); setEmail(state!.email ?? ''); setProblem(null); }}>Change address</button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor="order-email">Your email (optional)</label>
          <p className="small muted">{shopName} uses it only for emails about this order.</p>
          <div className="row nowrap">
            <input id="order-email" className="input" type="email" required maxLength={200} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <button className="btn primary" disabled={busy}>{busy ? 'Sending' : 'Send code'}</button>
          </div>
        </>
      )}
      {problem && <p className="small" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
    </form>
  );
}
