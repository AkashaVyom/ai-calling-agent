import { hashPassword } from '../src/auth.js';
import { prisma } from '../src/db.js';

/** Adds the AkashaVyom Labs login that creates shops. An existing login is left as it is. */
export async function savePlatformAdmin(): Promise<void> {
  const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.PLATFORM_ADMIN_PASSWORD?.trim();
  if (!email || !password) {
    console.log('Skipped the platform login: set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD in server/.env.');
    return;
  }
  if (password.length < 10) throw new Error('PLATFORM_ADMIN_PASSWORD needs at least 10 characters.');
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    if (existing.role !== 'PLATFORM') throw new Error('PLATFORM_ADMIN_EMAIL is already used by a shop login. Use a different email.');
    return;
  }
  await prisma.user.create({
    data: { email, name: 'AkashaVyom Labs', role: 'PLATFORM', shopId: null, passwordHash: await hashPassword(password) },
  });
  console.log('Platform login is ready.');
}
