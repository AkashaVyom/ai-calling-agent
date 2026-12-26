import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { messageOf } from '../lib/api';
import { pushState, turnOffPush, turnOnPush, type PushState } from '../lib/push';

/** Lets this phone or computer ring when Dhwani is closed. */
export function NotificationNote() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void pushState().then(setState, () => setState('not-possible')); }, []);
  const change = async (run: () => Promise<PushState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await run());
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };
  if (state === null || state === 'not-possible') return null;
  if (state === 'on') {
    return <p className="muted small" style={{ marginBottom: 24 }}>This device rings when Dhwani is closed and you are online. <button type="button" className="text-btn" disabled={busy} onClick={() => void change(async () => { await turnOffPush(); return 'off'; })}>Turn off</button></p>;
  }
  return (
    <div className="note info spread" style={{ marginBottom: 28 }}>
      <span className="grow">
        <strong>Get calls when Dhwani is closed</strong><br />
        {state === 'off' && 'This device shows a notification when a customer calls. You also stay logged in here, so use it only on your own device.'}
        {state === 'blocked' && 'Notifications are blocked. Tap the icon beside the web address, allow notifications, then open this page again.'}
        {state === 'needs-home-screen' && 'On an iPhone, first tap Share, then “Add to Home Screen”. Open Dhwani from there and turn notifications on.'}
        {error && <span role="alert" style={{ display: 'block', color: 'var(--bad)' }}>{error}</span>}
      </span>
      {state === 'off' && <button type="button" className="btn compact" disabled={busy} onClick={() => void change(turnOnPush)}><BellRing size={17} strokeWidth={1.7} />{busy ? 'One moment' : 'Turn on'}</button>}
    </div>
  );
}
