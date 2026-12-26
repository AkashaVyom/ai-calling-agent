import { Bot, UserPlus } from 'lucide-react';
import { useData } from '../lib/hooks';
import { useLive, useShopChanges } from './StaffLive';

interface AiCall { id: string; productName: string | null; handledByAi: boolean; transcript: Array<{ id: string; role: 'customer' | 'ai'; text: string }> }

/** Calls that the AI has right now. A person can read along and take over. */
export function AiCalls() {
  const { state, busy, takeOver } = useLive();
  const { data, reload } = useData<{ calls: AiCall[] }>('/shop/live-ai');
  useShopChanges(['ai', 'calls'], reload);
  if (!data?.calls.length) return null;
  return (
    <section className="ai-now" aria-label="Calls with the AI now">
      {data.calls.map((c) => (
        <article className="panel agent" key={c.id}>
          <div className="spread">
            <h2><Bot size={21} strokeWidth={1.6} />{c.handledByAi ? 'The AI is talking to a customer' : 'The AI is joining a call'}</h2>
            <button className="btn primary compact" disabled={busy || Boolean(state?.activeCall)} onClick={() => void takeOver(c.id)}><UserPlus size={17} strokeWidth={1.7} />{busy ? 'Joining' : 'Join call'}</button>
          </div>
          {c.productName && <p className="item-text">About {c.productName}</p>}
          {c.transcript.length > 0 && <ul className="lines" aria-live="off">{c.transcript.map((l) => <li key={l.id}><span className="muted">{l.role === 'ai' ? 'AI' : 'Customer'}:</span> {l.text}</li>)}</ul>}
        </article>
      ))}
    </section>
  );
}
