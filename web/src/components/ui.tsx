import { Moon, Phone, Sun, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import logo from '../assets/logo.svg';
import { messageOf } from '../lib/api';
import { Link } from '../lib/router';

export function Brand({ to = '/', shop }: { to?: string; shop?: string }) {
  return (
    <Link to={to} className="brand">
      <img src={logo} alt="" />
      <span className="brand-words"><span className="brand-name">Dhwani</span><span className="brand-by">by AkashaVyom Labs</span></span>
      {shop && <span className="brand-shop">{shop}</span>}
    </Link>
  );
}

export function ThemeButton() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark');
  const change = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    setDark(!dark);
    try {
      localStorage.setItem('avl-theme', next);
    } catch {
      // The choice lasts until the page closes.
    }
  };
  return (
    <button type="button" className="icon-btn" onClick={change} aria-label={dark ? 'Use light colours' : 'Use dark colours'}>
      {dark ? <Sun size={20} strokeWidth={1.6} /> : <Moon size={20} strokeWidth={1.6} />}
    </button>
  );
}

export function Orbit({ tone = 'staff', moving = false, size, children }: { tone?: 'staff' | 'ai' | 'ended'; moving?: boolean; size?: string; children?: ReactNode }) {
  return (
    <div className={`orbit ${tone} ${moving ? 'moving' : ''}`} style={size ? ({ '--size': size } as React.CSSProperties) : undefined} aria-hidden="true">
      <svg className="path" viewBox="0 0 100 100">
        <circle className="track" cx="50" cy="50" r="41" />
        <circle className="track" cx="50" cy="50" r="48" strokeDasharray="0.4 2.2" />
        <g className="mover"><circle cx="50" cy="9" r="1.7" /></g>
        <g className="mover slow"><circle cx="16" cy="84" r="1.2" /></g>
      </svg>
      <div className="planet">{children ?? <Phone size={34} strokeWidth={1.4} />}</div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (props: { id: string; className: string; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, className: 'input', ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) })}
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return children ? <div className="note bad" role="alert">{children}</div> : null;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** Shows the page's loading or error state until there is data. */
export function Loading({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return <p className="empty" role="status">Loading</p>;
  return <Empty title="This page could not load" action={<button className="btn" onClick={retry}>Try again</button>}>{error}</Empty>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="dialog-in">
        <div className="spread">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.6} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** A form that shows its own error and cannot be sent twice. */
export function Form({ onSubmit, action, busyText, extra, children }: { onSubmit: () => Promise<void>; action: string; busyText: string; extra?: ReactNode; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
    } catch (err) {
      if (alive.current) setError(messageOf(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      {children}
      <ErrorNote>{error}</ErrorNote>
      <div className="dialog-foot">
        {extra}
        <button className="btn primary" disabled={busy}>{busy ? busyText : action}</button>
      </div>
    </form>
  );
}

export function Confirm({ title, children, action, onConfirm, onClose }: { title: string; children: ReactNode; action: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <Form action={action} busyText="Please wait" onSubmit={onConfirm} extra={<button type="button" className="btn" onClick={onClose}>Cancel</button>}>
        <p>{children}</p>
      </Form>
    </Dialog>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('done');
    } catch {
      setState('failed');
    }
    window.setTimeout(() => setState('idle'), 2500);
  };
  return (
    <button type="button" className="btn compact" onClick={() => void copy()}>
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Select the text to copy it' : label}
    </button>
  );
}

export function PasswordCard({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  return (
    <Dialog title="Share this login" onClose={onClose}>
      <p>Send these to the person yourself. They choose their own password when they first log in. The password is shown only once.</p>
      <code className="code">{`${window.location.origin}/login\nEmail: ${email}\nPassword: ${password}`}</code>
      <div className="dialog-foot">
        <CopyButton text={`${window.location.origin}/login\nEmail: ${email}\nPassword: ${password}`} label="Copy login" />
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Dialog>
  );
}
