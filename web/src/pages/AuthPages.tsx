import { Phone } from 'lucide-react';
import { useState } from 'react';
import { Eclipse } from '../components/Eclipse';
import { Brand, Field, Form, ThemeButton } from '../components/ui';
import { api, setToken } from '../lib/api';
import { useTitle } from '../lib/hooks';
import { Link } from '../lib/router';

function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth">
      <header className="topbar narrow"><div className="topbar-in"><Brand /><span className="grow" /><ThemeButton /></div></header>
      <main className="auth-main"><div className="auth-box">{children}</div></main>
    </div>
  );
}

export function LoginPage({ notice, onLogin }: { notice: string | null; onLogin: () => Promise<void> }) {
  useTitle('Log in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <AuthFrame>
      <div><h1>Log in</h1><p className="muted" style={{ marginTop: 8 }}>For shop staff and admins.</p></div>
      {notice && <div className="note info" role="status">{notice}</div>}
      <Form action="Log in" busyText="Logging in" onSubmit={async () => {
        const { token } = await api<{ token: string }>('POST', '/auth/login', { body: { email, password } });
        setToken(token);
        await onLogin();
      }}>
        <Field label="Email">{(p) => <input {...p} required type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(p) => <input {...p} required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
      </Form>
      <p className="small muted">Forgot your password? Your shop admin can give you a new one.</p>
    </AuthFrame>
  );
}

export function PasswordForm({ onChanged }: { onChanged: () => Promise<void> }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  return (
    <Form action="Save password" busyText="Saving" onSubmit={async () => {
      if (next !== again) throw new Error('The two new passwords are not the same.');
      const { token } = await api<{ token: string }>('POST', '/auth/password', { body: { current, next } });
      setToken(token);
      await onChanged();
    }}>
      <Field label="Current password">{(p) => <input {...p} required type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
      <Field label="New password" hint="At least 10 characters.">{(p) => <input {...p} required minLength={10} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      <Field label="New password again">{(p) => <input {...p} required type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />}</Field>
    </Form>
  );
}

export function FirstPasswordPage({ onChanged }: { onChanged: () => Promise<void> }) {
  useTitle('Choose a password');
  return (
    <AuthFrame>
      <div><h1>Choose your password</h1><p className="muted" style={{ marginTop: 8 }}>The password you were given works only once.</p></div>
      <PasswordForm onChanged={onChanged} />
    </AuthFrame>
  );
}

export function LandingPage() {
  useTitle('Calls for your shop');
  return (
    <div className="landing">
      <header className="topbar narrow"><div className="topbar-in"><Brand /><span className="grow" /><Link to="/login" className="btn primary compact">Log in</Link></div></header>
      <main className="hero">
        <div>
          <p className="hero-name">Dhwani <span lang="te">ధ్వని</span></p>
          <h1><span>Never Miss</span><span>a Customer</span><span className="accent">Call.</span></h1>
          <p>Customers call your shop straight from your website. Your team and an AI assistant help them in Telugu, Hindi or English, and orders and messages are saved for you.</p>
          <div className="row"><Link to="/login" className="btn primary">Log in to your shop</Link><Link to="/call/demo-shop" className="btn"><Phone size={18} strokeWidth={1.7} />Try the demo shop</Link></div>
        </div>
        <Eclipse />
      </main>
      <footer className="foot">Dhwani is made by <a href="https://akashavyomlabs.vercel.app/">AkashaVyom Labs</a>. © {new Date().getFullYear()}</footer>
    </div>
  );
}
