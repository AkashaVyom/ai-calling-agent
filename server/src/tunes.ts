import { prisma } from './db.js';
import { AppError } from './errors.js';

/** The tunes themselves are played by the website. Keep this list the same as web/src/lib/tunes.ts. */
export const BUILT_IN_TUNES = ['veena', 'flute', 'bells', 'piano', 'sitar', 'classic'] as const;
export const MAX_TUNE_BYTES = 2 * 1024 * 1024;
export const MAX_TUNES = 5;

/** Looks at the file itself, not its name, so only real audio is stored and served. */
export function audioType(data: Buffer): string | null {
  const text = (from: number, to: number) => data.subarray(from, to).toString('latin1');
  if (data.length < 128) return null;
  if (text(0, 3) === 'ID3' || (data[0] === 0xff && (data[1]! & 0xe6) === 0xe2)) return 'audio/mpeg';
  if (text(4, 8) === 'ftyp' && /^(M4A|mp4|isom|dash)/.test(text(8, 12))) return 'audio/mp4';
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'audio/wav';
  return null;
}

/** A built-in tune, "none" where silence is allowed, or a tune that this shop uploaded. */
export async function requireTune(shopId: string, value: string, allowNone: boolean): Promise<void> {
  if ((BUILT_IN_TUNES as readonly string[]).includes(value) || (allowNone && value === 'none')) return;
  const id = value.startsWith('custom:') ? value.slice(7) : null;
  if (id && (await prisma.shopTune.count({ where: { id, shopId } })) === 1) return;
  throw new AppError(400, 'Please choose a tune from the list.');
}
