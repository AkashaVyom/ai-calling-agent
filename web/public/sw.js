// Shows a notification when a customer calls and the dashboard is closed.
const server = new URL(self.location.href).searchParams.get('server') || self.location.origin;
const last = new Map();
const STOP_AFTER_MS = 9000; // The server sends a new one every 5 seconds while the call rings.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function closeWhenOver(tag) {
  const mine = Date.now();
  last.set(tag, mine);
  await new Promise((resolve) => setTimeout(resolve, STOP_AFTER_MS));
  if (last.get(tag) !== mine) return;
  last.delete(tag);
  for (const notice of await self.registration.getNotifications({ tag })) notice.close();
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    // Still show something, because browsers require it.
  }
  const isCall = data.type === 'call';
  const tag = isCall ? `call-${data.callId}` : 'dhwani';
  const work = [
    self.registration.showNotification(data.title || 'Dhwani', {
      body: data.body || 'Open Dhwani to see what is new.', tag, icon: '/icon-192.png', badge: '/badge-96.png',
      ...(isCall ? { renotify: true, requireInteraction: true, vibrate: [500, 200, 500, 200, 500] } : {}),
    }),
  ];
  if (isCall) {
    work.push(closeWhenOver(tag));
    // Tells the server that this phone really rings, so the customer is not sent to the AI too early.
    work.push(fetch(`${server}/api/public/ring-arrived`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callId: data.callId, key: data.key }) }).catch(() => {}));
  }
  event.waitUntil(Promise.all(work));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((pages) => {
      const open = pages.find((page) => new URL(page.url).pathname.startsWith('/app'));
      return open ? open.focus() : self.clients.openWindow('/app');
    })
  );
});
