import { CheckCircle2, Circle } from 'lucide-react';
import { CopyButton, Empty, Loading } from '../components/ui';
import type { ShopRequest } from '../lib/api';
import { useData, useTitle } from '../lib/hooks';
import { Link } from '../lib/router';
import { useLive, useShopChanges } from '../staff/StaffLive';
import { RequestRow } from './RequestsPage';

interface Dashboard {
  today: { total: number; byStaff: number; byAi: number; missed: number; limit: number };
  openRequests: number;
  recentRequests: ShopRequest[];
  setup: { products: boolean; answers: boolean; hours: boolean; team: boolean };
}

export function TodayPage() {
  useTitle('Today');
  const { user, state } = useLive();
  const { data, error, reload } = useData<Dashboard>('/shop/dashboard');
  useShopChanges(['calls', 'requests', 'team'], reload);
  if (!data) return <Loading error={error} retry={() => void reload()} />;
  const { today, setup } = data;
  const link = `${window.location.origin}/call/${user.shop!.slug}`;
  const steps = [
    { done: setup.hours, text: 'Set your opening hours', to: '/app/settings' },
    { done: setup.products, text: 'Add your products and prices', to: '/app/products' },
    { done: setup.answers, text: 'Add answers to common questions', to: '/app/answers' },
    { done: setup.team, text: 'Add the staff who answer calls', to: '/app/team' },
  ];
  const figures = [['Calls', today.total], ['Answered by staff', today.byStaff], ['Answered by AI', today.byAi], ['Not answered', Math.max(0, today.missed)]] as const;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Today</h1>
          <p>{state?.isOnline ? 'You are online. New calls ring here first.' : 'You are offline. Switch to Online at the top to receive calls.'}</p>
        </div>
      </div>
      <dl className="figures">
        {figures.map(([label, value]) => <div key={label} className={value === 0 ? 'zero' : ''}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {today.total >= today.limit * 0.8 && <div className="note" style={{ marginTop: 24 }}>You have used {today.total} of {today.limit} calls today. After that, customers cannot call until tomorrow.</div>}

      {user.role === 'ADMIN' && steps.some((s) => !s.done) && (
        <section className="section">
          <h2>Get your shop ready</h2>
          <div className="panel agent">
            <p>The AI uses only what you add here. It does not guess prices or rules.</p>
            <ul className="steps" style={{ marginTop: 10 }}>
              {steps.map((s) => (
                <li key={s.to} className={s.done ? 'done' : ''}>
                  {s.done ? <CheckCircle2 size={20} strokeWidth={1.6} /> : <Circle size={20} strokeWidth={1.6} />}
                  {s.done ? <span className="muted">{s.text}</span> : <Link to={s.to}>{s.text}</Link>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section className="section">
        <div className="spread"><h2>Waiting for you</h2>{data.openRequests > 0 && <Link to="/app/requests">See all {data.openRequests}</Link>}</div>
        {data.recentRequests.length === 0
          ? <Empty title="Nothing is waiting">Orders and messages from customers appear here.</Empty>
          : <ul className="list">{data.recentRequests.map((r) => <RequestRow key={r.id} request={r} onDone={reload} />)}</ul>}
      </section>

      <section className="section">
        <h2>Your call link</h2>
        <div className="panel spread">
          <div className="grow"><p className="item-text">Customers call you from this page.</p><a href={link} target="_blank" rel="noreferrer" style={{ overflowWrap: 'anywhere' }}>{link}</a></div>
          <CopyButton text={link} label="Copy link" />
        </div>
      </section>
    </>
  );
}
