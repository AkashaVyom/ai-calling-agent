import { AudioLines, FileSpreadsheet, Languages, ListChecks, Phone, Play, Receipt, Square, Tags } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import dashboard from '../assets/dashboard.webp';
import { Eclipse } from '../components/Eclipse';
import { Brand } from '../components/ui';
import { useTitle } from '../lib/hooks';
import { Link } from '../lib/router';
import { playTune, TUNES, unlockSound } from '../lib/tunes';
import './landing.css';

const COMPANY = 'https://akashavyomlabs.vercel.app';
const STEPS = [
  ['The customer taps “Call us”', 'The call starts in the browser. There is no app to install and no number to dial.'],
  ['Your team rings first', 'Everyone who is online hears it. The first person to accept gets the call.'],
  ['The AI helps if nobody can', 'It says that it is an AI, answers questions and takes the order.'],
  ['Everything is saved', 'You see who called, what they said and what they ordered.'],
] as const;
const PARTS = [
  [Languages, 'Telugu, Hindi and English', 'Customers speak the way they like. The AI answers in the same language.'],
  [Tags, 'Only your real prices', 'The AI uses the products, prices and answers you add. It does not guess.'],
  [Receipt, 'Orders with a PDF', 'Each order has a number, the items and the total. Customers can keep it as a PDF.'],
  [ListChecks, 'Follow every order', 'Move an order from new to called, confirmed and delivered, so nobody is forgotten.'],
  [AudioLines, 'Listen or read again', 'Staff calls can be recorded, and customers are told first. AI calls are saved as text.'],
  [FileSpreadsheet, 'Products from Excel', 'Add your whole price list from one Excel or CSV file.'],
] as const;

export function LandingPage() {
  useTitle('Calls for your shop');
  const more = useRef<HTMLElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  useEffect(() => {
    if (!playing) return;
    const stop = playTune(playing, 0.5, 8);
    const over = window.setTimeout(() => setPlaying(null), 8000);
    return () => {
      stop();
      window.clearTimeout(over);
    };
  }, [playing]);

  const listen = (id: string) => {
    void unlockSound();
    setPlaying((old) => (old === id ? null : id));
  };
  const showMore = () => more.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  return (
    <>
      <div className="landing">
        <header className="topbar narrow"><div className="topbar-in"><Brand /><span className="grow" /><Link to="/login" className="btn primary compact">Log in</Link></div></header>
        <section className="hero">
          <div>
            <p className="hero-name">Dhwani <span lang="te">ధ్వని</span></p>
            <h1><span>Never Miss</span><span>a Customer</span><span className="accent">Call.</span></h1>
            <p>Customers call your shop straight from your website. Your team and an AI assistant help them in Telugu, Hindi or English, and orders and messages are saved for you.</p>
            <div className="row"><Link to="/login" className="btn primary">Log in to your shop</Link><Link to="/call/demo-shop" className="btn"><Phone size={18} strokeWidth={1.7} />Try the demo shop</Link></div>
            <button type="button" className="hero-more" onClick={showMore}>See what it does</button>
          </div>
          <Eclipse />
        </section>
      </div>

      <main className="show">
        <section ref={more}>
          <h2>How a call works</h2>
          <ol className="show-steps">
            {STEPS.map(([name, text]) => <li key={name}><h3>{name}</h3><p>{text}</p></li>)}
          </ol>
        </section>
        <section>
          <h2>What you can do with Dhwani</h2>
          <div className="show-parts">
            {PARTS.map(([Icon, name, text]) => <div key={name}><i><Icon size={20} strokeWidth={1.8} /></i><h3>{name}</h3><p>{text}</p></div>)}
          </div>
        </section>
        <section className="show-split">
          <div>
            <h2>See your day at a glance</h2>
            <p>Today’s calls, who answered them, and the orders and messages that wait for you.</p>
          </div>
          <img src={dashboard} width={1600} height={1000} loading="lazy" alt="The Today page of a made-up furniture shop in Dhwani" />
        </section>
        <section>
          <h2>Choose the sound of your shop</h2>
          <p>Customers hear music while they wait. Tap one to listen, or add your own music later.</p>
          <div className="show-tunes">
            {TUNES.map(({ id, name }) => (
              <button type="button" key={id} aria-pressed={playing === id} onClick={() => listen(id)}>{playing === id ? <Square size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}{name}</button>
            ))}
          </div>
        </section>
      </main>

      <footer className="show-foot">
        <div>
          <span>Dhwani is made by <a href={`${COMPANY}/`}>AkashaVyom Labs</a></span>
          <nav aria-label="Company"><a href={`${COMPANY}/privacy/`}>Privacy</a><a href={`${COMPANY}/terms/`}>Terms</a><a href={`${COMPANY}/contact/`}>Contact</a></nav>
        </div>
      </footer>
    </>
  );
}
