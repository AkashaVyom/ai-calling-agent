import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { config } from './config.js';

export interface SessionPayload {
  sub: string;
  /** Must match User.sessionVersion, so blocking someone signs them out at once. */
  ver: number;
  exp: number;
}

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const ARGON2ID = 2; // @node-rs/argon2 Algorithm.Argon2id (numeric to satisfy isolatedModules)

export async function hashPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: ARGON2ID,
    memoryCost: 19456, // OWASP baseline (19 MiB)
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** Easy to read out loud: no 0/O or 1/l/I. */
export function createTemporaryPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const part = () => Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  return `${part()}-${part()}-${part()}`;
}

function sign(input: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(input).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function createSessionToken(
  user: { sub: string; ver: number },
  secret: string = config.SESSION_SECRET,
  ttlMs: number = TOKEN_TTL_MS
): string {
  const payload: SessionPayload = { sub: user.sub, ver: user.ver, exp: Date.now() + ttlMs };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${sign(`session:${encoded}`, secret)}`;
}

export function verifySessionToken(token: string, secret: string = config.SESSION_SECRET): SessionPayload | null {
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, sign(`session:${encoded}`, secret))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.sub || typeof parsed.ver !== 'number' || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  const [scheme, token] = (authHeader ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/** Proves "I am the customer of this one call". Knowing the call ID alone is not enough. */
export function customerCallKey(callId: string): string {
  return sign(`customer-call:${callId}`, config.SESSION_SECRET);
}

/** Proves "I am the AI sent to this one call". It does not work for any other call or shop. */
export function agentCallKey(callId: string): string {
  return sign(`agent-call:${callId}`, config.SESSION_SECRET);
}
