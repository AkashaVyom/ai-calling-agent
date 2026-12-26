import { Mic, MicOff, Phone, PhoneOff, UserRound } from 'lucide-react';
import { Orbit } from '../components/ui';
import { formatClock } from '../lib/format';
import { useServerClock } from '../lib/hooks';
import { useLive } from './StaffLive';

/** The incoming call and the running call. Stays on screen on every page. */
export function CallDock() {
  const { state, voice, busy, error, soundReady, turnOnSound, accept, decline, rejoin, end } = useLive();
  const active = state?.activeCall ?? null;
  const incoming = state?.ringing[0] ?? null;
  const now = useServerClock(state?.now, Boolean(active || incoming));

  if (active) {
    const away = voice.status === 'idle' || voice.status === 'lost';
    const left = (Date.parse(active.endsAt) - now) / 1000;
    return (
      <section className="dock" aria-label="Current call">
        <Orbit size="112px"><UserRound size={24} strokeWidth={1.4} /></Orbit>
        <h2 aria-live="polite">{away && !busy ? 'You left this call' : voice.status === 'connected' ? 'On a call' : voice.status === 'reconnecting' ? 'Reconnecting' : 'Connecting'}</h2>
        <p>{active.customerName} <span className="num">{formatClock((now - Date.parse(active.answeredAt)) / 1000)}</span></p>
        {left < 45 && <p>The call ends in {Math.max(0, Math.ceil(left))} seconds.</p>}
        {away && !busy && <button className="btn primary wide" onClick={() => void rejoin()}><Phone size={18} />Go back to the call</button>}
        {voice.soundBlocked && <button className="btn primary wide" onClick={voice.allowSound}>Tap to hear the call</button>}
        {error && <div className="note" role="alert">{error}</div>}
        <div className="controls">
          {!away && (
            <button className={`round ${voice.muted ? 'on' : ''}`} onClick={() => void voice.toggleMute()} aria-pressed={voice.muted}>
              <span>{voice.muted ? <MicOff size={24} strokeWidth={1.6} /> : <Mic size={24} strokeWidth={1.6} />}</span>{voice.muted ? 'Unmute' : 'Mute'}
            </button>
          )}
          <button className="round end" onClick={() => void end()}><span><PhoneOff size={24} strokeWidth={1.6} /></span>End call</button>
        </div>
      </section>
    );
  }
  if (incoming) {
    const seconds = Math.max(0, Math.ceil((Date.parse(incoming.ringEndsAt) - now) / 1000));
    const more = (state?.ringing.length ?? 1) - 1;
    return (
      <section className="dock" aria-label="Incoming call">
        <Orbit size="112px" moving><Phone size={24} strokeWidth={1.4} /></Orbit>
        <h2 aria-live="assertive">{incoming.customerName} is calling</h2>
        <p><span className="num">{seconds}</span> seconds left to answer{more > 0 ? `. ${more} more waiting` : ''}</p>
        {!soundReady && <button className="btn wide" onClick={turnOnSound}>Turn on the ring sound</button>}
        {error && <div className="note" role="alert">{error}</div>}
        <div className="controls">
          <button className="round end" disabled={busy} onClick={() => void decline(incoming.id)}><span><PhoneOff size={24} strokeWidth={1.6} /></span>Decline</button>
          <button className="round answer" disabled={busy} onClick={() => void accept(incoming.id)}><span><Phone size={24} strokeWidth={1.6} /></span>{busy ? 'Joining' : 'Accept'}</button>
        </div>
      </section>
    );
  }
  return null;
}
