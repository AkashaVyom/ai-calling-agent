import { BadgePercent, CalendarClock, Home, Inbox, LogOut, Menu, MessageCircleQuestion, Package, Phone, Settings, Users, KeyRound, Wrench } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Brand, Dialog, ThemeButton } from '../components/ui';
import { useData } from '../lib/hooks';
import { Link, usePath } from '../lib/router';
import { CallDock } from './CallDock';
import { AiCalls } from './AiCalls';
import { useLive, useShopChanges } from './StaffLive';
import { WorkButton } from './WorkButton';

const PAGES = [
  { to: '/app', label: 'Today', icon: Home },
  { to: '/app/calls', label: 'Calls', icon: Phone },
  { to: '/app/requests', label: 'Requests', icon: Inbox },
  { to: '/app/tickets', label: 'Tickets', icon: Wrench },
  { to: '/app/products', label: 'Products', icon: Package },
  { to: '/app/offers', label: 'Offers', icon: BadgePercent },
  { to: '/app/answers', label: 'Answers', icon: MessageCircleQuestion },
  { to: '/app/team', label: 'Team', icon: Users },
  { to: '/app/attendance', label: 'Attendance', icon: CalendarClock },
  { to: '/app/settings', label: 'Settings', icon: Settings },
];

export function Shell({ children, onLogout }: { children: ReactNode; onLogout: () => void }) {
  const path = usePath();
  const { user, state, connected, soundReady, turnOnSound, setOnline, error } = useLive();
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const requests = useData<{ requests: unknown[] }>('/shop/requests');
  useShopChanges(['requests'], requests.reload);
  const waiting = requests.data?.requests.length ?? 0;
  const tickets = useData<{ tickets: unknown[] }>('/shop/tickets');
  useShopChanges(['tickets'], tickets.reload);
  const counts: Record<string, number> = { '/app/requests': waiting, '/app/tickets': tickets.data?.tickets.length ?? 0 };
  const pages = PAGES.filter((p) => p.to !== '/app/attendance' || user.shop?.attendanceOn);

  useEffect(() => {
    if (!error || state?.activeCall || state?.ringing.length) return;
    setToast(error);
    const id = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(id);
  }, [error, state]);

  const isHere = (to: string) => (to === '/app' ? path === to : path.startsWith(to));
  const links = (items: typeof PAGES, close?: () => void) =>
    items.map(({ to, label, icon: Icon }) => (
      <Link key={to} to={to} aria-current={isHere(to) ? 'page' : undefined} onClick={close}>
        <Icon size={20} strokeWidth={1.6} />{label}
        {(counts[to] ?? 0) > 0 && <span className="count" aria-label={`${counts[to]} open`}>{counts[to]! > 99 ? '99+' : counts[to]}</span>}
      </Link>
    ));
  const account = (close?: () => void) => (
    <>
      <Link to="/app/password" onClick={close}><KeyRound size={20} strokeWidth={1.6} />Change password</Link>
      <a href="/login" onClick={(e) => { e.preventDefault(); onLogout(); }}><LogOut size={20} strokeWidth={1.6} />Log out</a>
    </>
  );
  const online = state?.isOnline ?? false;

  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <Brand to="/app" shop={user.shop?.name} />
          <span className="grow" />
          <WorkButton />
          <button
            type="button" className="presence" role="switch" aria-checked={online}
            disabled={!connected || !state || Boolean(state.activeCall)} onClick={() => setOnline(!online)}
          >
            {!connected ? 'Connecting' : state?.activeCall ? 'On a call' : online ? 'Online' : 'Offline'}
            <span className="switch" />
          </button>
          <ThemeButton />
        </div>
      </header>
      <div className="shell">
        <aside className="side">
          <nav className="nav" aria-label="Main">{links(pages)}</nav>
          <div className="side-foot">
            <p className="item-title">{user.name}</p>
            <p className="small muted">{user.role === 'ADMIN' ? 'Shop admin' : 'Staff'}</p>
          </div>
          <nav className="nav" aria-label="Account">{account()}</nav>
        </aside>
        <main className="page">
          {user.shop?.status === 'PAUSED' && <div className="note" style={{ marginBottom: 24 }}>Calls to your shop are paused. Please contact AkashaVyom Labs.</div>}
          {online && !soundReady && !state?.ringing.length && (
            <div className="note spread" style={{ marginBottom: 24 }}>Your browser is blocking the ring sound.<button className="btn compact" onClick={turnOnSound}>Turn on sound</button></div>
          )}
          <AiCalls />
          {children}
        </main>
      </div>
      <nav className="tabbar" aria-label="Main">
        {links(pages.slice(0, 3))}
        <button type="button" onClick={() => setMenu(true)} aria-current={pages.slice(3).some((p) => isHere(p.to)) ? 'page' : undefined}><Menu size={20} strokeWidth={1.6} />More</button>
      </nav>
      {menu && (
        <Dialog title={user.name} onClose={() => setMenu(false)}>
          <nav className="nav" aria-label="More">{links(pages.slice(3), () => setMenu(false))}{account(() => setMenu(false))}</nav>
        </Dialog>
      )}
      <CallDock />
      {toast && <div className="toast" role="alert">{toast}</div>}
    </>
  );
}
