import { useCallback, useEffect, useState } from 'react';
import { Empty } from './components/ui';
import { ApiError, api, getToken, messageOf, setToken, type User } from './lib/api';
import { Link, navigate, usePath } from './lib/router';
import { useTitle } from './lib/hooks';
import { turnOffPush } from './lib/push';
import { FirstPasswordPage, LoginPage, PasswordForm } from './pages/AuthPages';
import { CallDetailPage, CallsPage } from './pages/CallsPage';
import { AttendancePage } from './pages/AttendancePage';
import { ConfirmEmailPage } from './pages/ConfirmEmailPage';
import { CustomerCallPage } from './pages/CustomerCallPage';
import { AnswersPage, ProductsPage } from './pages/KnowledgePages';
import { LandingPage } from './pages/IntroPage';
import { OffersPage } from './pages/OffersPage';
import { PlatformPage } from './pages/PlatformPage';
import { RequestsPage } from './pages/RequestsPage';
import { SettingsPage } from './pages/SettingsPage';
import { TicketsPage } from './pages/TicketsPage';
import { TeamPage } from './pages/TeamPage';
import { TodayPage } from './pages/TodayPage';
import { Shell } from './staff/Shell';
import { StaffLive } from './staff/StaffLive';

function NotFound({ to }: { to: string }) {
  useTitle('Page not found');
  return <Empty title="We could not find this page" action={<Link to={to} className="btn">Go back</Link>}>The address may be wrong or old.</Empty>;
}

function PasswordPage({ onChanged }: { onChanged: () => Promise<void> }) {
  useTitle('Change password');
  return (
    <>
      <div className="page-head"><div><h1>Change password</h1><p>Your other devices are signed out.</p></div></div>
      <div style={{ maxWidth: 460 }}><PasswordForm onChanged={onChanged} /></div>
    </>
  );
}

function SignedInArea({ path }: { path: string }) {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setUser((await api<{ user: User }>('GET', '/auth/me')).user);
      setNotice(null);
    } catch (err) {
      // Only a refused login signs you out. A sleeping server does not.
      if (err instanceof ApiError && err.status === 401) setToken(null);
      else setProblem(messageOf(err));
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    if (getToken()) void load();
    const signedOut = () => {
      if (!getToken()) return;
      setToken(null);
      setUser(null);
      setNotice('Please log in again.');
    };
    window.addEventListener('avl:signed-out', signedOut);
    return () => window.removeEventListener('avl:signed-out', signedOut);
  }, [load]);

  const logout = useCallback(async () => {
    await turnOffPush().catch(() => {}); // Before the login ends, so this phone does not ring for someone who left.
    await api('POST', '/auth/logout').catch(() => {});
    setToken(null);
    setUser(null);
    navigate('/login');
  }, []);

  const home = user?.role === 'PLATFORM' ? '/platform' : '/app';
  const wrongPlace = user && !user.mustChangePassword && !path.startsWith(home);
  useEffect(() => {
    if (wrongPlace) navigate(home, true);
    else if (!checking && !user && !problem && path !== '/login') navigate('/login', true);
  }, [wrongPlace, home, checking, user, problem, path]);

  if (problem) return <Empty title="We cannot reach the server" action={<button className="btn" onClick={() => void load()}>Try again</button>}>{problem} A free server can need about a minute to wake up.</Empty>;
  if (checking) return <p className="empty" role="status">Loading</p>;
  if (!user) return <LoginPage notice={notice} onLogin={load} />;
  if (user.mustChangePassword) return <FirstPasswordPage onChanged={load} />;
  if (wrongPlace) return null;
  if (user.role === 'PLATFORM') return <PlatformPage onLogout={() => void logout()} />;

  const detail = path.match(/^\/app\/calls\/([^/]+)$/);
  const page = detail ? <CallDetailPage key={detail[1]} id={detail[1]!} /> : {
    '/app': <TodayPage />, '/app/calls': <CallsPage />, '/app/requests': <RequestsPage />, '/app/products': <ProductsPage />,
    '/app/tickets': <TicketsPage />, '/app/offers': <OffersPage />, '/app/attendance': <AttendancePage />,
    '/app/answers': <AnswersPage />, '/app/team': <TeamPage />, '/app/settings': <SettingsPage onSaved={() => void load()} />,
    '/app/password': <PasswordPage onChanged={async () => { await load(); navigate('/app'); }} />,
  }[path] ?? <NotFound to="/app" />;
  return <StaffLive user={user}><Shell onLogout={() => void logout()}>{page}</Shell></StaffLive>;
}

export function App() {
  const path = usePath();
  // Links from the first version keep working.
  const moved = path === '/staff' ? '/app' : path === '/staff/calls' ? '/app/calls' : null;
  useEffect(() => { if (moved) navigate(moved, true); }, [moved]);
  if (moved) return null;
  if (path === '/') return <LandingPage />;
  const call = path.match(/^\/call\/([^/]+)$/);
  if (call) return <CustomerCallPage key={call[1]} slug={call[1]!} />;
  if (path === '/confirm-email') return <ConfirmEmailPage />;
  if (path === '/login' || path === '/platform' || path.startsWith('/app')) return <SignedInArea path={path} />;
  return <NotFound to="/" />;
}
