import { Pause, Play, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNote } from '../components/ui';
import { ApiError, getToken, api, messageOf, serverUrl, type ShopSettings, type Tune } from '../lib/api';
import { useData } from '../lib/hooks';
import { playTune, TUNES } from '../lib/tunes';

type Change = (change: Partial<Pick<ShopSettings, 'ringTune' | 'callerTune'>>) => void;

/** Lets the shop hear and choose its music. */
export function TunePicker({ disabled, ringTune, callerTune, onChange }: { disabled: boolean; ringTune: string; callerTune: string; onChange: Change }) {
  const { data, reload } = useData<{ tunes: Tune[] }>('/shop/tunes');
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(() => {});

  const silence = useCallback(() => {
    stop.current();
    stop.current = () => {};
    setPlaying(null);
  }, []);
  useEffect(() => silence, [silence]);

  const listen = (key: string, tune: string) => {
    const again = playing === key;
    silence();
    if (again) return;
    stop.current = playTune(tune, 0.6);
    setPlaying(key);
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError('This file is too big. Please use music up to 2 MB. About 1 to 2 minutes of MP3 fits.');
      return;
    }
    setBusy(true);
    try {
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'My tune';
      const res = await fetch(`${serverUrl()}/api/shop/tunes?name=${encodeURIComponent(name)}`, {
        method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${getToken()}` },
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new ApiError(res.status, body.error ?? 'We could not save this music. Please try again.');
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We could not save this music. Please check your internet and try again.');
    }
    setBusy(false);
  };
  const remove = async (tune: Tune) => {
    setError(null);
    silence();
    try {
      await api('DELETE', `/shop/tunes/${tune.id}`);
      const value = `custom:${tune.id}`;
      if (ringTune === value) onChange({ ringTune: 'veena' });
      if (callerTune === value) onChange({ callerTune: 'flute' });
      await reload();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const own = data?.tunes ?? [];
  const options = [...TUNES.map((t) => ({ value: t.id as string, name: t.name as string })), ...own.map((t) => ({ value: `custom:${t.id}`, name: t.name }))];
  const list = (kind: 'ringTune' | 'callerTune', selected: string) => (
    <div role="radiogroup" aria-labelledby={`${kind}-title`}>
      {[...options, ...(kind === 'callerTune' ? [{ value: 'none', name: 'No music' }] : [])].map((option) => {
        const key = `${kind}:${option.value}`;
        return (
          <div className="tune" key={option.value}>
            <label><input type="radio" name={kind} disabled={disabled} checked={selected === option.value} onChange={() => onChange({ [kind]: option.value })} />{option.name}</label>
            {option.value !== 'none' && (
              <button type="button" className="icon-btn" aria-label={`${playing === key ? 'Stop' : 'Play'} ${option.name}`} onClick={() => listen(key, option.value)}>
                {playing === key ? <Pause size={19} strokeWidth={1.7} /> : <Play size={19} strokeWidth={1.7} />}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <section className="section stack">
      <h2>Music</h2>
      <div className="two">
        <div><h3 id="ringTune-title">When a call comes to staff</h3><p className="small muted" style={{ margin: '4px 0 8px' }}>Your staff hear this.</p>{list('ringTune', ringTune)}</div>
        <div><h3 id="callerTune-title">While the customer waits</h3><p className="small muted" style={{ margin: '4px 0 8px' }}>Customers hear this until someone answers.</p>{list('callerTune', callerTune)}</div>
      </div>
      {!disabled && (
        <div className="panel">
          <h3>Your own music</h3>
          <p className="item-text">MP3, M4A, OGG or WAV, up to 2 MB. Use only music you made or have permission to use. Film songs usually need permission.</p>
          {own.map((t) => (
            <div className="tune" key={t.id}><span className="grow">{t.name}</span><button type="button" className="icon-btn" aria-label={`Delete ${t.name}`} onClick={() => void remove(t)}><Trash2 size={18} strokeWidth={1.6} /></button></div>
          ))}
          <label className="btn compact" style={{ marginTop: 14 }}>
            <Upload size={17} strokeWidth={1.7} />{busy ? 'Saving' : 'Add music'}
            <input className="sr" type="file" accept="audio/*,.mp3,.m4a,.ogg,.wav" disabled={busy} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
    </section>
  );
}
