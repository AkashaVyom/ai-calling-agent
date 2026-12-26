import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { config } from './config.js';

export const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: config.DATABASE_URL,
    max: 8,
    idleTimeoutMillis: 30_000, // lets Neon fall asleep when nobody is using the app
    connectionTimeoutMillis: 15_000,
  }),
});

function isTransientDbError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: string }).code ?? '';
  if (['P1001', 'P1002', 'P1008', 'P1017', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'].includes(code)) return true;
  return /can't reach database|connection (reset|closed|terminated|timeout)|terminated unexpectedly|timed out|timeout exceeded|econnreset/i.test(
    error.message
  );
}

/** Runs a database action and tries once more if Neon was asleep. */
export async function withDbRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientDbError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return fn();
  }
}
