import { useState } from 'react';
import { Brand, Orbit, ThemeButton } from '../components/ui';
import { api, messageOf } from '../lib/api';
import { useTitle } from '../lib/hooks';

/** Opened from the code email. It needs one tap, because mail programs open links by themselves to check them. */
export function ConfirmEmailPage() {
  useTitle('Confirm email');
  const [state, setState] = useState<{ step: 'ask' | 'busy' | 'done' | 'failed'; text?: string }>({ step: 'ask' });
  const confirm = async () => {
    setState({ step: 'busy' });
    try {
      const { shopName } = await api<{ shopName: string }>('POST', '/public/confirm-email', { body: { token: window.location.hash.slice(1) } });
      setState({ step: 'done', text: `${shopName} can now send your order details to this address.` });
    } catch (err) {
      setState({ step: 'failed', text: messageOf(err) });
    }
  };
  return (
    <div className="call-page">
      <header className="topbar narrow"><div className="topbar-in"><Brand /><span className="grow" /><ThemeButton /></div></header>
      <main className="auth-main">
        <div className="stage" style={{ width: 'min(430px, 100%)' }}>
          <Orbit tone={state.step === 'failed' ? 'ended' : 'staff'} moving={state.step === 'busy'} size="150px" />
          <h1 style={{ fontSize: '1.55rem', marginTop: 24 }} aria-live="polite">{{ ask: 'Is this your email?', busy: 'One moment', done: 'Your email is confirmed', failed: 'This did not work' }[state.step]}</h1>
          <p>{state.text ?? 'Confirm it to get your order details by email.'}</p>
          {state.step !== 'done' && <div className="actions"><button className="btn primary big" disabled={state.step === 'busy'} onClick={() => void confirm()}>Confirm my email</button></div>}
        </div>
      </main>
      <footer className="foot">Calls by Dhwani, from AkashaVyom Labs</footer>
    </div>
  );
}
