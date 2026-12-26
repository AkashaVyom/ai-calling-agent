import { prisma, withDbRetry } from './db.js';

const DAY_MS = 24 * 3_600_000;

/**
 * Deletes finished calls older than each shop's own limit, with their words, messages and finished orders.
 * A call with an unfinished order or message stays until the shop finishes it.
 */
export async function deleteOldCalls(now = Date.now()): Promise<number> {
  const shops = await withDbRetry(() => prisma.shop.findMany({ where: { keepDays: { gt: 0 } }, select: { id: true, keepDays: true } }));
  let deleted = 0;
  for (const shop of shops) {
    const result = await prisma.call.deleteMany({
      where: {
        shopId: shop.id,
        createdAt: { lt: new Date(now - shop.keepDays * DAY_MS) },
        status: { in: ['ENDED', 'MISSED', 'DECLINED', 'FAILED'] },
        requests: { none: { status: 'OPEN' } },
      },
    });
    deleted += result.count;
  }
  return deleted;
}

/** Runs at every start and then once a day. */
export function startCleanup(): NodeJS.Timeout {
  const run = () =>
    deleteOldCalls()
      .then((count) => count > 0 && console.log(`Deleted ${count} old call(s).`))
      .catch((err: Error) => console.error('Could not delete old calls:', err.message));
  void run();
  const timer = setInterval(() => void run(), DAY_MS);
  timer.unref();
  return timer;
}
