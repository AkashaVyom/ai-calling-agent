import { api, keepLogin } from './api';

/** Notifications when the dashboard is closed. Works in the browser itself, with no app and no other account. */
export type PushState = 'on' | 'off' | 'blocked' | 'needs-home-screen' | 'not-possible';

const possible = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

async function worker(): Promise<ServiceWorkerRegistration> {
  const server = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
  await navigator.serviceWorker.register(`/sw.js?server=${encodeURIComponent(server)}`);
  return navigator.serviceWorker.ready;
}
const toBytes = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => Boolean(a) && new Uint8Array(a!).every((v, i) => v === b[i]);

export async function pushState(): Promise<PushState> {
  if (!possible()) return isApple() && !isInstalled() ? 'needs-home-screen' : 'not-possible';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  const found = await navigator.serviceWorker.getRegistration('/');
  return (await found?.pushManager.getSubscription()) ? 'on' : 'off';
}

/** Must be called from a tap. Browsers only ask for permission then. */
export async function turnOnPush(): Promise<PushState> {
  if (!possible()) return pushState();
  if ((await Notification.requestPermission()) !== 'granted') return pushState();
  await subscribe();
  return 'on';
}

async function subscribe(): Promise<void> {
  const { key } = await api<{ key: string }>('GET', '/shop/push-key');
  const bytes = toBytes(key);
  const { pushManager } = await worker();
  let subscription = await pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, bytes)) {
    await subscription.unsubscribe(); // The server has a new key. The old one would never ring.
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const { endpoint, keys } = subscription.toJSON();
  await api('POST', '/shop/devices', { body: { endpoint, keys } });
  keepLogin();
}

/** After every login: this browser belongs to the person who uses it now. */
export async function refreshPush(): Promise<void> {
  if ((await pushState()) === 'on') await subscribe();
}

export async function turnOffPush(): Promise<void> {
  if (!possible()) return;
  const found = await navigator.serviceWorker.getRegistration('/');
  const subscription = await found?.pushManager.getSubscription();
  if (!subscription) return;
  await api('POST', '/shop/devices/remove', { body: { endpoint: subscription.endpoint } }).catch(() => {});
  await subscription.unsubscribe();
}
