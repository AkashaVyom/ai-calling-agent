import { useCallback, useEffect, useRef, useState } from 'react';
import { api, messageOf } from './api';

/** Loads data, keeps showing the old data while loading again, and ignores answers that arrive late. */
export function useData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = (latest.current += 1);
    try {
      const next = await api<T>('GET', path);
      if (mine !== latest.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine === latest.current) setError(messageOf(err));
    }
  }, [path]);

  useEffect(() => {
    setData(null);
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  return { data, error, reload, setData };
}

/** Seconds on the server's clock, so a wrong clock on this device does not matter. */
export function useServerClock(serverNow: string | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  const offset = useRef(0);
  useEffect(() => {
    if (serverNow) offset.current = Date.parse(serverNow) - Date.now();
    setNow(Date.now());
  }, [serverNow]);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [running]);
  return now + offset.current;
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} | AkashaVyom Labs`;
  }, [title]);
}
