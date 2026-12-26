import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, getToken, messageOf, serverUrl, type User } from '../lib/api';
import { CallRecorder } from '../lib/recorder';
import { refreshPush } from '../lib/push';
import { playTune, unlockSound } from '../lib/tunes';
import { askForMicrophone, describeMicError, useVoice } from '../lib/voice';

export interface StaffState {
  sequence: number;
  now: string;
  isOnline: boolean;
  activeCall: { id: string; customerName: string | null; productName: string | null; tookOver: boolean; answeredAt: string; endsAt: string } | null;
  ringing: Array<{ id: string; customerName: string | null; productName: string | null; again: boolean; ringEndsAt: string }>;
}
interface Access { callId: string; token: string; serverUrl: string; record: boolean }

interface Live {
  user: User;
  state: StaffState | null;
  connected: boolean;
  soundReady: boolean;
  busy: boolean;
  recording: 'off' | 'on' | 'problem';
  error: string | null;
  voice: ReturnType<typeof useVoice>;
  setOnline: (online: boolean) => void;
  turnOnSound: () => void;
  accept: (callId: string) => Promise<void>;
  takeOver: (callId: string) => Promise<void>;
  decline: (callId: string) => Promise<void>;
  rejoin: () => Promise<void>;
  end: () => Promise<void>;
  /** Runs when this shop's data changed. */
  onChange: (listener: (what: string) => void) => () => void;
}

const LiveContext = createContext<Live | null>(null);
export const useLive = () => useContext(LiveContext)!;

/** Lives above all pages, so moving between pages never cuts a call or misses a ring. */
export function StaffLive({ user, children }: { user: User; children: ReactNode }) {
  const [state, setState] = useState<StaffState | null>(null);
  const [connected, setConnected] = useState(false);
  const [soundReady, setSoundReady] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState<'off' | 'on' | 'problem'>('off');
  const socket = useRef<Socket | null>(null);
  const listeners = useRef(new Set<(what: string) => void>());
  const voice = useVoice();
  const { connect, disconnect } = voice;
  /** The call this page is joined to, or joining. */
  const joined = useRef<string | null>(null);

  useEffect(() => {
    const live = io(serverUrl(), { auth: (send) => send({ role: 'staff', token: getToken() }) });
    socket.current = live;
    let first = true;
    live.on('connect', () => {
      setConnected(true);
      if (!first) listeners.current.forEach((listener) => listener('all')); // Changes may have been missed while away.
      first = false;
    });
    live.on('disconnect', (reason) => {
      setConnected(false);
      // After a password change the server closes old connections. Come back with the new login, or be signed out.
      if (reason === 'io server disconnect') window.setTimeout(() => socket.current === live && live.connect(), 1500);
    });
    live.on('connect_error', (err) => {
      setConnected(false);
      if (err.message === 'unauthorized') window.dispatchEvent(new Event('avl:signed-out'));
      else if (!live.active) window.setTimeout(() => live.connect(), 3000);
    });
    live.on('staff:state', (next: StaffState) => setState((old) => (old && old.sequence > next.sequence ? old : next)));
    live.on('staff:notice', ({ text }: { text: string }) => setError(text));
    live.on('shop:changed', ({ what }: { what: string }) => listeners.current.forEach((listener) => listener(what)));
    return () => {
      live.disconnect();
      socket.current = null;
    };
  }, []);

  useEffect(() => { void refreshPush().catch(() => {}); }, []);

  // Ring for the oldest waiting call, also after a refresh or reconnect.
  const ringTune = user.shop?.ringTune ?? 'veena';
  const stopPreview = useRef(() => {});
  /** A short taste of the ring, so the person knows what to listen for. */
  const preview = () => {
    stopPreview.current();
    stopPreview.current = playTune(ringTune, 0.5, 2.5);
  };
  const ringingId = state?.ringing[0]?.id ?? null;
  useEffect(() => {
    if (!ringingId) return;
    void unlockSound().then(setSoundReady);
    stopPreview.current();
    const stopTune = playTune(ringTune, 0.9);
    navigator.vibrate?.(400);
    const buzz = window.setInterval(() => navigator.vibrate?.(400), 1800);
    const title = document.title;
    let on = false;
    const blink = window.setInterval(() => {
      on = !on;
      document.title = on ? 'Incoming call' : title;
    }, 1000);
    let notice: Notification | null = null;
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try {
        notice = new Notification('Incoming call', { body: 'A customer is calling from your website.', tag: ringingId });
        notice.onclick = () => { window.focus(); notice?.close(); };
      } catch {
        // Android Chrome does not allow this kind of notice. The ring still works.
      }
    }
    return () => {
      stopTune();
      window.clearInterval(buzz);
      navigator.vibrate?.(0);
      window.clearInterval(blink);
      document.title = title;
      notice?.close();
    };
  }, [ringingId, ringTune]);

  // After a refresh the browser may block sound until the first tap.
  const isOnline = state?.isOnline ?? false;
  useEffect(() => {
    if (isOnline) void unlockSound().then(setSoundReady);
  }, [isOnline]);

  // The server says the call is over: leave the voice room.
  const activeId = state?.activeCall?.id ?? null;
  useEffect(() => {
    if (!state || busy) return;
    if (joined.current && joined.current !== activeId) {
      joined.current = null;
      void disconnect();
    }
  }, [state, activeId, busy, disconnect]);

  const join = useCallback(
    async (load: () => Promise<Access>) => {
      setBusy(true);
      setError(null);
      try {
        try {
          await askForMicrophone();
        } catch (err) {
          setError(describeMicError(err));
          return;
        }
        const access = await load();
        joined.current = access.callId;
        // The customer was told about recording before they called. Without that notice, record is false.
        const recorder = access.record ? new CallRecorder(access.callId, () => setRecording('problem')) : undefined;
        setRecording(!recorder ? 'off' : recorder.start() ? 'on' : 'problem');
        await connect(access.serverUrl, access.token, recorder).catch((err: unknown) => {
          joined.current = null;
          throw new Error(describeMicError(err));
        });
      } catch (err) {
        setError(messageOf(err));
      } finally {
        setBusy(false);
      }
    },
    [connect]
  );

  // Must stay the same function: a new one on every render would cancel waiting refreshes.
  const onChange = useCallback((listener: (what: string) => void) => {
    listeners.current.add(listener);
    return () => void listeners.current.delete(listener);
  }, []);

  const value: Live = {
    user, state, connected, soundReady, busy, recording, error, voice,
    setOnline(online) {
      setError(null);
      if (online) {
        void unlockSound().then(setSoundReady);
        preview();
        if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
      }
      socket.current?.emit('staff:set-online', online, (reply: { ok: boolean; error?: string }) => {
        if (!reply.ok) setError(reply.error ?? 'Could not change your status.');
      });
    },
    turnOnSound: () => {
      void unlockSound().then(setSoundReady);
      if (!ringingId) preview();
    },
    accept: (callId) => join(() => api<Access>('POST', `/calls/${callId}/staff/accept`)),
    takeOver: (callId) => join(() => api<Access>('POST', `/calls/${callId}/staff/take-over`)),
    rejoin: () => join(() => api<Access>('POST', `/calls/${activeId}/staff/rejoin`)),
    async decline(callId) {
      setError(null);
      await api('POST', `/calls/${callId}/staff/decline`).catch((err) => setError(messageOf(err)));
    },
    async end() {
      const id = activeId;
      joined.current = null;
      await disconnect();
      if (id) await api('POST', `/calls/${id}/staff/end`).catch((err) => setError(messageOf(err)));
    },
    onChange,
  };
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

/** Loads a list again whenever something in this shop changes. */
export function useShopChanges(kinds: string[], reload: () => void): void {
  const { onChange } = useLive();
  const key = kinds.join();
  useEffect(() => {
    let wait: number | undefined;
    const stop = onChange((what) => {
      if (what !== 'all' && !key.split(',').includes(what)) return;
      window.clearTimeout(wait);
      wait = window.setTimeout(reload, 250); // Several quick changes cause one load.
    });
    return () => {
      stop();
      window.clearTimeout(wait);
    };
  }, [key, onChange, reload]);
}
