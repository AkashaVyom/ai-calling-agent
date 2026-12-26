import { Bot, Clock, Mic, MicOff, Phone, PhoneOff, ShieldCheck, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { CustomerOrder } from '../components/CustomerOrder';
import { EmailBox } from '../components/EmailBox';
import { ProductCard } from '../components/Photos';
import { Brand, Field, Form, Orbit, ThemeButton } from '../components/ui';
import { ApiError, api, messageOf, recall, remember, serverUrl, type CallView, type EmailState, type PublicShop, type ShownProduct } from '../lib/api';
import { formatClock, formatRupees } from '../lib/format';
import { useServerClock, useTitle } from '../lib/hooks';
import { downloadOrderPdf, type OrderSummary } from '../lib/orderPdf';
import { photoUrl } from '../lib/photos';
import { playTune, unlockSound } from '../lib/tunes';
import { askForMicrophone, describeMicError, useVoice } from '../lib/voice';

const TEST_MODE = import.meta.env.VITE_TEST_MODE !== 'off';
const SAVED_CALL = 'avl_customer_call';
const ENDED_STEP = 9999; // The server uses the same number

interface Access { token: string | null; serverUrl: string | null }
interface Started extends Access { callId: string; key: string; state: CallView }

const ENDED_TEXT: Record<string, [string, string]> = {
  customer_hangup: ['Call ended', 'Thank you for calling.'],
  staff_hangup: ['Call ended', 'Thank you for calling.'],
  ai_finished: ['Call ended', 'Thank you for calling.'],
  time_limit: ['Call ended', 'Calls can be 5 minutes long. You can call again.'],
  customer_left: ['The connection was lost', 'You can call again.'],
};
const FORM_TEXT: Record<string, string> = {
  customer_wants_message: 'The shop will call you back.',
  staff_left: 'The connection to the shop was lost. Leave your number and the shop will call you back.',
  ai_failed: 'The assistant stopped working. Leave your number and the shop will call you back.',
};

export function CustomerCallPage({ slug }: { slug: string }) {
  const [shop, setShop] = useState<PublicShop | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [wakingLong, setWakingLong] = useState(false);
  const [starting, setStarting] = useState(false);
  const [call, setCall] = useState<CallView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [sent, setSent] = useState(false);
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [wantsPdf, setWantsPdf] = useState(true);
  const [pdf, setPdf] = useState<'none' | 'saved' | 'failed'>('none');
  /** The order this customer saw during the call. Only that one may download by itself. */
  const seenOrder = useRef<string | null>(null);
  const [product, setProduct] = useState<ShownProduct | null>(null);
  const [showcase, setShowcase] = useState<ShownProduct[]>([]);
  /** Opened by the AI or the staff during the call. */
  const [shown, setShown] = useState<ShownProduct | null>(null);
  const shownBox = useRef<HTMLElement>(null);
  const [email, setEmail] = useState<EmailState | null>(null);
  const [ticketNumber, setTicketNumber] = useState<number | null>(null);
  const [form, setForm] = useState<{ name: string; phone: string; message: string; kind: 'message' | 'problem' }>({ name: '', phone: '', message: '', kind: 'message' });
  const session = useRef<{ callId: string; key: string } | null>(null);
  const socket = useRef<Socket | null>(null);
  const { status, muted, soundBlocked, connect, disconnect, toggleMute, allowSound } = useVoice();
  useTitle(shop ? `Call ${shop.name}` : 'Call');

  // ---------- the server decides what is happening; this page only shows it ----------

  const show = useCallback(
    (view: CallView) => {
      if (view.callId !== session.current?.callId) return;
      setCall((old) => (old && old.callId === view.callId && old.step > view.step ? old : view));
      if (view.phase === 'ended') {
        // The connection stays: the staff member may finish writing the order just after the call.
        remember(SAVED_CALL, null);
        void disconnect();
      }
    },
    [disconnect]
  );

  const follow = useCallback(
    (next: { callId: string; key: string }) => {
      session.current = next;
      remember(SAVED_CALL, JSON.stringify({ ...next, slug }));
      socket.current?.disconnect();
      // Every connect and reconnect gets the full state again, so nothing can be missed.
      socket.current = io(serverUrl(), { auth: { role: 'customer', ...next } });
      socket.current.on('call:state', show);
      socket.current.on('call:order', (next: OrderSummary) => next.callId === session.current?.callId && setOrder(next));
      socket.current.on('call:product', (next: { callId: string; product: ShownProduct }) => next.callId === session.current?.callId && setShown(next.product));
      // The AI may open the box. Later news about the code must not close it.
      socket.current.on('call:email', (next: EmailState) => next.callId === session.current?.callId && setEmail((old) => ({ ...next, ask: next.ask ?? old?.ask, suggested: next.suggested ?? old?.suggested })));
    },
    [show, slug]
  );

  const hangup = useCallback(
    async (wantsMessage: boolean) => {
      const current = session.current;
      if (!current) return;
      setCall((old) => old && { ...old, phase: 'ended', step: ENDED_STEP, reason: wantsMessage ? 'customer_wants_message' : 'customer_hangup', offerForm: wantsMessage });
      remember(SAVED_CALL, null);
      await disconnect();
      await api('POST', `/calls/${current.callId}/hangup`, { callKey: current.key, body: { wantsMessage } }).catch(() => {});
    },
    [disconnect]
  );

  const joinVoice = useCallback(
    async (access: Access) => {
      if (!access.token || !access.serverUrl) return;
      try {
        await connect(access.serverUrl, access.token);
      } catch (err) {
        setError(describeMicError(err));
        await hangup(true);
      }
    },
    [connect, hangup]
  );

  // ---------- opening the page ----------

  useEffect(() => {
    let stopped = false;
    const slow = window.setTimeout(() => setWakingLong(true), 4000);
    const load = async () => {
      const giveUpAt = Date.now() + 100_000; // A free server can need about a minute to wake up.
      while (!stopped) {
        try {
          const wanted = new URLSearchParams(window.location.search).get('product');
          const { shop: found, product: about, showcase: others } = await api<{ shop: PublicShop; product: ShownProduct | null; showcase: ShownProduct[] }>('GET', `/public/shops/${encodeURIComponent(slug)}${wanted ? `?product=${encodeURIComponent(wanted)}` : ''}`);
          if (stopped) return;
          setShop(found);
          setProduct(about);
          setShowcase(others);
          const saved = JSON.parse(recall(SAVED_CALL) ?? 'null') as { callId: string; key: string; slug: string } | null;
          if (saved?.slug === slug) {
            const back = await api<Access & { state: CallView }>('POST', `/calls/${saved.callId}/resume`, { callKey: saved.key }).catch(() => null);
            if (stopped) return;
            if (back && back.state.phase !== 'ended') {
              follow({ callId: saved.callId, key: saved.key });
              show(back.state);
              await joinVoice(back);
            } else {
              remember(SAVED_CALL, null);
            }
          }
          return;
        } catch (err) {
          const temporary = err instanceof ApiError && (err.status === 0 || err.status >= 500);
          if (stopped) return;
          if (!temporary || Date.now() > giveUpAt) {
            setProblem(messageOf(err));
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2500));
        }
      }
    };
    void load();
    return () => {
      stopped = true;
      window.clearTimeout(slow);
      socket.current?.disconnect();
      socket.current = null;
    };
  }, [slug, follow, joinVoice, show]);

  // Tell the server at once when the page closes. If it was only a refresh, the call is picked up again.
  useEffect(() => {
    const leaving = () => socket.current?.disconnect();
    const returned = (event: PageTransitionEvent) => event.persisted && session.current && window.location.reload();
    window.addEventListener('pagehide', leaving);
    window.addEventListener('pageshow', returned);
    return () => {
      window.removeEventListener('pagehide', leaving);
      window.removeEventListener('pageshow', returned);
    };
  }, []);

  const start = async () => {
    if (starting) return;
    setStarting(true);
    void unlockSound(); // Must happen during the tap, or phones keep the tune silent.
    setError(null);
    setSent(false);
    setWriting(false);
    setOrder(null);
    setWantsPdf(true);
    setPdf('none');
    setEmail(null);
    setShown(null);
    seenOrder.current = null;
    try {
      await askForMicrophone();
    } catch (err) {
      setError(describeMicError(err));
      setStarting(false);
      return;
    }
    try {
      const started = await api<Started>('POST', '/calls/start', { body: { shopSlug: slug, sawRecordingNotice: shop?.recordCalls === true, ...(product ? { productId: product.id } : {}) } });
      session.current = { callId: started.callId, key: started.key };
      if (started.state.phase !== 'ended') follow({ callId: started.callId, key: started.key });
      show(started.state);
      setStarting(false);
      await joinVoice(started);
    } catch (err) {
      setError(messageOf(err));
      setStarting(false);
    }
  };

  const sendMessage = async () => {
    const current = session.current!;
    const { ticketNumber: number } = await api<{ ticketNumber?: number }>('POST', `/calls/${current.callId}/message`, { callKey: current.key, body: form });
    setTicketNumber(number ?? null);
    setSent(true);
    setForm({ name: '', phone: '', message: '', kind: 'message' });
  };

  // The shop's caller tune plays while the customer waits, and stops when someone answers.
  const waiting = call?.phase === 'ringing' || call?.phase === 'ai-joining';
  const callerTune = shop?.callerTune;
  useEffect(() => (waiting && callerTune ? playTune(callerTune, 0.35) : undefined), [waiting, callerTune]);

  // The PDF is saved once, when the call ends. During the call a download could cut the sound on some phones.
  const ended = call?.phase === 'ended';
  useEffect(() => {
    if (!order) return;
    if (!ended) {
      seenOrder.current = order.callId;
      return;
    }
    if (!wantsPdf || seenOrder.current !== order.callId) return; // An order written after the call has a button only.
    seenOrder.current = null;
    downloadOrderPdf(order).then(() => setPdf('saved'), () => setPdf('failed'));
  }, [ended, order, wantsPdf]);
  useEffect(() => {
    if (!ended) return;
    const id = window.setTimeout(() => socket.current?.disconnect(), 10 * 60_000);
    return () => window.clearTimeout(id);
  }, [ended]);

  useEffect(() => { if (shown) shownBox.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [shown]);

  const talking = call?.phase === 'staff' || call?.phase === 'ai';
  const now = useServerClock(call?.now, talking);
  const seconds = call?.answeredAt ? (now - Date.parse(call.answeredAt)) / 1000 : 0;
  const left = call?.endsAt ? (Date.parse(call.endsAt) - now) / 1000 : Infinity;

  // ---------- the call panel ----------

  const again = <button className="btn primary big" onClick={() => void start()} disabled={starting}>{starting ? 'Calling' : 'Call again'}</button>;
  const errorNote = error && <div className="note bad" role="alert">{error}</div>;
  let stage: React.ReactNode;

  if (sent) {
    stage = (
      <div className="stage">
        <Orbit />
        <h2 aria-live="polite">{ticketNumber ? `Your ticket number is ${ticketNumber}` : 'Your message is saved'}</h2>
        <p>{shop?.name} will call you back.</p>
        <div className="actions">{again}</div>
        {errorNote}
      </div>
    );
  } else if (call?.phase === 'ended' && ((call.offerForm && !order) || writing)) {
    stage = (
      <div className="stage form">
        <h2>Leave a message</h2>
        <p>{FORM_TEXT[call.reason ?? ''] ?? (call.offerForm ? 'Nobody can answer right now. Leave your number and the shop will call you back.' : 'The shop will call you back.')}</p>
        {errorNote}
        <div style={{ marginTop: 20 }}>
          <Form action="Send message" busyText="Sending" onSubmit={sendMessage} extra={<button type="button" className="btn" onClick={() => void start()} disabled={starting}>{starting ? 'Calling' : 'Call again'}</button>}>
            <Field label="Your name">{(p) => <input {...p} required maxLength={100} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
            <Field label="Phone number">{(p) => <input {...p} required type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />}</Field>
            <fieldset className="choice">
              <legend>What is it about?</legend>
              {([['message', 'A question or an order'], ['problem', 'A problem or a repair']] as const).map(([kind, label]) => <label key={kind}><input type="radio" name="kind" checked={form.kind === kind} onChange={() => setForm({ ...form, kind })} />{label}</label>)}
            </fieldset>
            <Field label="Message">{(p) => <textarea {...p} required maxLength={1000} rows={3} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />}</Field>
          </Form>
        </div>
      </div>
    );
  } else if (call?.phase === 'ended') {
    const [title, text] = ENDED_TEXT[call.reason ?? ''] ?? ['Call ended', ''];
    stage = (
      <div className="stage">
        <Orbit tone="ended"><PhoneOff size={34} strokeWidth={1.4} /></Orbit>
        <h2 aria-live="polite">{title}</h2>
        <p>{text}</p>
        {errorNote}
        <div className="actions">{again}<button className="btn" onClick={() => setWriting(true)}>Leave a message</button></div>
      </div>
    );
  } else if (call) {
    const ai = call.phase === 'ai' || call.phase === 'ai-joining';
    const [title, text] = {
      ringing: call.again ? ['Reconnecting you to the shop', 'The connection was lost. Please stay, we are calling someone else.'] : ['Calling the shop', 'Please wait for someone to answer.'],
      'ai-joining': call.again ? ['One moment, please', 'We are connecting you again. Please stay on this page.'] : ['Connecting you to an AI assistant', 'The shop staff cannot answer right now. This can take up to 30 seconds.'],
      ai: ['Talking to an AI assistant', 'It speaks Telugu, Hindi and English. Your words are saved for the shop.'],
      staff: ['Talking to the shop', call.recorded ? 'This call is recorded for the shop.' : ''],
    }[call.phase];
    stage = (
      <div className="stage">
        <Orbit tone={ai ? 'ai' : 'staff'} moving={!talking}>
          {call.phase === 'ai' || call.phase === 'ai-joining' ? <Bot size={36} strokeWidth={1.4} /> : talking ? <UserRound size={36} strokeWidth={1.4} /> : <Phone size={34} strokeWidth={1.4} />}
        </Orbit>
        <h2 aria-live="polite">{title}</h2>
        {talking && <p className="clock" aria-label="Call time">{formatClock(seconds)}</p>}
        {text && <p>{text}</p>}
        {talking && left < 45 && <p>The call ends in {Math.max(0, Math.ceil(left))} seconds.</p>}
        {status === 'reconnecting' && <div className="note" role="status">Your internet is weak. Reconnecting.</div>}
        {status === 'lost' && <div className="note bad" role="alert">The voice connection was lost. <button className="btn compact" onClick={() => window.location.reload()}>Reconnect</button></div>}
        {soundBlocked && <div className="actions"><button className="btn primary" onClick={allowSound}>Tap to hear the call</button></div>}
        <div className="controls">
          <button className={`round ${muted ? 'on' : ''}`} onClick={() => void toggleMute()} aria-pressed={muted} disabled={status !== 'connected' && status !== 'reconnecting'}>
            <span>{muted ? <MicOff size={24} strokeWidth={1.6} /> : <Mic size={24} strokeWidth={1.6} />}</span>{muted ? 'Unmute' : 'Mute'}
          </button>
          <button className="round end" onClick={() => void hangup(false)}><span><PhoneOff size={24} strokeWidth={1.6} /></span>End call</button>
        </div>
        {!talking && <div className="actions"><button className="btn" onClick={() => void hangup(true)}>Leave a message instead</button></div>}
      </div>
    );
  } else {
    stage = (
      <div className="stage">
        <Orbit moving={!shop && !problem} tone={shop?.isPaused || problem ? 'ended' : 'staff'} />
        <h2 aria-live="polite">{problem ? 'This page could not open' : !shop ? 'Getting ready' : shop.isPaused ? 'Calls are paused' : 'Talk to us now'}</h2>
        <p>
          {problem ?? (!shop
            ? wakingLong ? 'The call service is waking up. This can take about a minute.' : 'One moment please.'
            : shop.isPaused ? `Please call ${shop.phone}.` : [shop.recordCalls ? 'Calls with our staff are recorded.' : 'Speak to our staff from your browser.', shop.aiEnabled && 'If they cannot answer, an AI assistant helps, and its calls are saved as text.'].filter(Boolean).join(' '))}
        </p>
        {errorNote}
        <div className="actions">
          {problem ? <button className="btn" onClick={() => window.location.reload()}>Try again</button>
            : !shop?.isPaused && <button className="btn primary big" disabled={!shop || starting} onClick={() => void start()}><Phone size={20} strokeWidth={1.8} />{starting ? 'Calling' : 'Call us'}</button>}
        </div>
      </div>
    );
  }

  const emailBox = shop?.emailOn && session.current && (
    <EmailBox key={session.current.callId} call={session.current} state={email} shopName={shop.name} ended={ended} />
  );

  return (
    <div className="call-page">
      <header className="topbar narrow"><div className="topbar-in"><Brand /><span className="grow" /><ThemeButton /></div></header>
      <main className="call-main">
        <div className="call-title">
          <h1>{shop?.name ?? (problem ? 'Shop not available' : 'Opening the shop')}</h1>
          {product && <div className="about-product"><ProductCard product={product} /></div>}
          {shop?.description && <p className="muted" style={{ marginTop: 12 }}>{shop.description}</p>}
        </div>
        <div className="call-info">
          {shop && (
            <ul className="facts">
              <li><Clock size={19} strokeWidth={1.6} /><span>{shop.openStatus && <strong>{shop.openStatus.text}<br /></strong>}<span className="muted">{shop.openingHours}</span></span></li>
              <li><Phone size={19} strokeWidth={1.6} /><span>{shop.phone}</span></li>
              <li><ShieldCheck size={19} strokeWidth={1.6} /><span className="muted">Free from your browser, with no app.{shop.recordCalls ? ' By calling, you agree that the shop keeps the recording. Only the shop can listen to it.' : ' Calls with staff are not recorded.'}</span></li>
            </ul>
          )}
          {TEST_MODE && shop && <div className="note" style={{ marginTop: 24 }}>This is a test version. Please use a made-up name, phone number and order.</div>}
        </div>
        <section className="call-stage" aria-label="Call">{stage}{shown && call && <section className="summary shown" ref={shownBox} aria-live="polite" aria-label="Product from the shop"><p className="small muted">{call.phase === 'ended' ? 'Shown during your call' : 'The shop is showing you this'}</p><ProductCard product={shown} /></section>}{order && call && <CustomerOrder order={order} ended={call.phase === 'ended'} wantsPdf={wantsPdf} onWantsPdf={setWantsPdf} pdf={pdf} email={emailBox} />}{!order && email?.ask && call && call.phase !== 'ended' && <section className="summary" aria-label="Email">{emailBox}</section>}</section>
        {!call && showcase.length > 0 && (
          <section className="showcase" aria-label="Products">
            <h2>Our products</h2>
            <ul>
              {showcase.filter((p) => p.id !== product?.id).map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => { setProduct(p); window.history.replaceState(null, '', `?product=${p.id}`); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                    <img src={photoUrl(p.photos[0]!, true)} alt="" loading="lazy" />
                    <span className="item-title">{p.name}</span>
                    <span className="num">{formatRupees(p.priceInr)}{p.listPriceInr !== null && <s className="muted">{formatRupees(p.listPriceInr)}</s>}</span>
                    {!p.available && <span className="small muted">Out of stock now</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
      <footer className="foot">Calls by Dhwani, from AkashaVyom Labs</footer>
    </div>
  );
}
