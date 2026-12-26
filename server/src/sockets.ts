import type { CallEngine } from './engine.js';
import { viewOf } from './engine.js';
import { customerCallKey, safeEqual } from './auth.js';
import { prisma, withDbRetry } from './db.js';
import type { Live } from './live.js';
import type { EmailChecks } from './emailCheck.js';
import { AppError } from './errors.js';
import { showOrderToCustomer } from './orders.js';
import { loadUserFromToken, type CurrentUser } from './middleware.js';

type Reply = (data: { ok: boolean; error?: string }) => void;

export function registerSockets(live: Live, engine: CallEngine, emails: EmailChecks): void {
  live.io.use(async (socket, next) => {
    try {
      const auth = socket.handshake.auth as { role?: unknown; token?: unknown; callId?: unknown; key?: unknown };
      if (auth.role === 'customer') {
        // The key is given only to the person who started this call.
        if (typeof auth.callId !== 'string' || typeof auth.key !== 'string' || !safeEqual(auth.key, customerCallKey(auth.callId))) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.callId = auth.callId;
        next();
        return;
      }
      const user = await loadUserFromToken(typeof auth.token === 'string' ? auth.token : null);
      if (!user?.shopId || user.mustChangePassword) {
        next(new Error('unauthorized'));
        return;
      }
      socket.data.user = user;
      next();
    } catch {
      next(new Error('try_again'));
    }
  });

  live.io.on('connection', (socket) => {
    const fail = (err: unknown) => console.error('[socket]', (err as Error).message);

    if (socket.data.callId) {
      const callId = socket.data.callId as string;
      void socket.join(`call:${callId}`);
      withDbRetry(() => prisma.call.findUnique({ where: { id: callId } }))
        .then((call) => {
          if (!call) return undefined;
          socket.emit('call:state', viewOf(call));
          return showOrderToCustomer(live, callId).then(() => emails.show(callId));
        })
        .catch(fail);
      socket.on('disconnect', () => {
        if (!live.isCustomerConnected(callId)) engine.customerPageClosed(callId);
      });
      return;
    }

    const user = socket.data.user as CurrentUser;
    const shopId = user.shopId!;
    void socket.join([`user:${user.id}`, `shop:${shopId}`]);
    engine.staffState(user.id).then((state) => socket.emit('staff:state', state)).catch(fail);
    live.shopChanged(shopId, 'team');

    socket.on('staff:set-online', (online: unknown, reply?: Reply) => {
      engine
        .setOnline(user.id, shopId, online === true)
        .then(() => reply?.({ ok: true }))
        .catch((err) => {
          if (!(err instanceof AppError)) fail(err);
          reply?.({ ok: false, error: err instanceof AppError ? err.message : 'Could not change your status. Please try again.' });
        });
    });
    socket.on('disconnect', () => {
      if (!live.isStaffConnected(user.id)) engine.staffPageClosed(user.id, shopId).catch(fail);
    });
  });
}
