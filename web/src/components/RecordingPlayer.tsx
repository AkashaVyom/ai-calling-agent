import { useEffect, useRef, useState } from 'react';
import { getToken, serverUrl } from '../lib/api';

/** The sound is loaded only when someone asks for it, with their login. */
export function RecordingPlayer({ callId, recordingId, label }: { callId: string; recordingId: string; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const latest = useRef<string | null>(null);
  useEffect(() => () => { if (latest.current) URL.revokeObjectURL(latest.current); }, []);

  const load = async () => {
    setState('loading');
    try {
      const res = await fetch(`${serverUrl()}/api/shop/calls/${callId}/recordings/${recordingId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error();
      latest.current = URL.createObjectURL(await res.blob());
      setUrl(latest.current);
      setState('idle');
    } catch {
      setState('failed');
    }
  };
  if (url) {
    return (
      <audio
        controls autoPlay src={url} aria-label={label} style={{ width: '100%' }}
        onLoadedMetadata={(e) => {
          // Browser recordings do not say how long they are. Jumping to the end once makes the player find out.
          const audio = e.currentTarget;
          if (audio.duration !== Infinity) return;
          audio.currentTime = 1e7;
          audio.ontimeupdate = () => { audio.ontimeupdate = null; audio.currentTime = 0; };
        }}
      />
    );
  }
  return (
    <div className="row">
      <button className="btn" disabled={state === 'loading'} onClick={() => void load()}>{state === 'loading' ? 'Loading' : label}</button>
      {state === 'failed' && <span className="small" role="alert" style={{ color: 'var(--bad)' }}>This recording could not load. Please try again.</span>}
    </div>
  );
}
