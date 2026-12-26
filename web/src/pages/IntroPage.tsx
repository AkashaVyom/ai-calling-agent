import { ArrowRight, Bot, Camera, ClipboardCheck, Phone, Play, Receipt, Square, Tags } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import dashboard from '../assets/dashboard.webp';
import logo from '../assets/logo.svg';
import { Eclipse } from '../components/Eclipse';
import { useTitle } from '../lib/hooks';
import { Link } from '../lib/router';
import { playTune, TUNES, unlockSound } from '../lib/tunes';
import './intro.css';

const COMPANY = 'https://akashavyomlabs.vercel.app';
const DEMO = '/call/demo-shop';
const PARTS = [
  [Phone, 'Calls from your website', 'Customers tap “Call us” or scan a QR code. They need no app, only internet.'],
  [Bot, 'AI when nobody is free', 'Your staff ring first. If they cannot answer, the AI talks in Telugu, Hindi or English.'],
  [Receipt, 'Orders with a receipt', 'Every order gets a number and a total. The customer sees it on the screen and gets a PDF.'],
  [Camera, 'Show your products', 'Add up to 5 photos for each product. You or the AI can open them on the customer’s screen during the call.'],
  [Tags, 'True prices, stock and offers', 'The AI says only the prices you entered. Count your stock, and nobody can sell the last piece twice.'],
  [ClipboardCheck, 'Your team and tickets', 'Staff punch in at the shop, and complaints get a number, a person and a reminder.'],
] as const;

/** The first page, in the same design as Titan and the AkashaVyom Labs website. */
export function LandingPage() {
  useTitle('Calls for your shop');
  const parts = useRef<HTMLElement>(null);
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

  return (
    <div className="intro">
      <div className="intro-navy">
        <header>
          <div className="intro-wide">
            <Link to="/" className="intro-brand"><img src={logo} alt="" width={34} height={34} />Dhwani</Link>
            <nav aria-label="Account">
              <Link to={DEMO} className="intro-btn quiet spare">Try the demo</Link>
              <Link to="/login" className="intro-btn blue">Log in</Link>
            </nav>
          </div>
        </header>
        <section className="intro-wide intro-hero">
          <div>
            <h1>Never miss a <em>customer call</em></h1>
            <p>Customers call your shop straight from your website. Your team answers first, and an AI assistant helps when they cannot.</p>
            <div className="intro-row">
              <Link to={DEMO} className="intro-btn blue big">Try a demo call <ArrowRight size={17} /></Link>
              <Link to="/login" className="intro-btn line big">Log in to your shop</Link>
            </div>
            <p className="intro-hint">Dhwani (<span lang="te">ధ్వని</span>) means sound.</p>
            <button type="button" className="intro-link" onClick={() => parts.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>See what it does</button>
          </div>
          <Eclipse />
        </section>
      </div>

      <main className="intro-wide intro-body">
        <section ref={parts}>
          <h2>What you can do with Dhwani</h2>
          <div className="intro-parts">
            {PARTS.map(([Icon, name, text]) => (
              <div key={name}><i><Icon size={19} /></i><h3>{name}</h3><p>{text}</p></div>
            ))}
          </div>
        </section>
        <section className="intro-split">
          <div>
            <h2>Your whole day on one screen</h2>
            <p>Orders waiting, customers to call back, open tickets, who is at work and what is running low.</p>
          </div>
          <img src={dashboard} width={1600} height={1000} loading="lazy" alt="The Today page of a made-up furniture shop in Dhwani" />
        </section>
        <section>
          <h2>Choose the sound of your shop</h2>
          <p className="intro-lead">Your customers hear music while they wait. Tap one to listen.</p>
          <div className="intro-tunes">
            {TUNES.map(({ id, name }) => (
              <button type="button" key={id} aria-pressed={playing === id} onClick={() => listen(id)}>{playing === id ? <Square size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}{name}</button>
            ))}
          </div>
        </section>
      </main>

      <footer className="intro-foot">
        <div className="intro-wide">
          <span>Dhwani is made by <a href={`${COMPANY}/`}>AkashaVyom Labs</a></span>
          <nav aria-label="Company"><a href={`${COMPANY}/privacy/`}>Privacy</a><a href={`${COMPANY}/terms/`}>Terms</a><a href={`${COMPANY}/contact/`}>Contact</a></nav>
        </div>
      </footer>
    </div>
  );
}
