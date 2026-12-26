/** Finds the right product or answer when customers use other words, plurals, spelling slips or another script. */

export interface ProductFact {
  name: string;
  aliases: string;
  category: string;
  priceInr: number;
  description: string;
}
export interface AnswerFact {
  question: string;
  aliases: string;
  answer: string;
}

const FILLER = new Set(
  ('a an the is are do you have of for to in on what how much many i want need price cost rate about your my me any please tell and with it ' +
    'entha dhara dara undi unda kavali kya hai kitna kitne keemat daam chahiye ka ki ke ' +
    'ధర ఎంత ఉంది ఉందా కావాలి రేటు कीमत दाम कितना कितने क्या है चाहिए का की के').split(' ')
);

export function normalise(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

/** sofas -> sofa, boxes -> box, delivery stays delivery. */
function stem(word: string): string {
  if (!/^[a-z]+$/.test(word) || word.length < 4) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

const words = (text: string) => normalise(text).split(' ').filter(Boolean).map(stem);

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length >= 4 && long.startsWith(short)) return 0.9;
  if (short.length < 4) return 0;
  const pairs = (word: string) => {
    const chars = [...word];
    return chars.slice(1).map((c, i) => chars[i]! + c);
  };
  const left = pairs(a);
  const right = pairs(b);
  let shared = 0;
  const pool = [...right];
  for (const pair of left) {
    const at = pool.indexOf(pair);
    if (at >= 0) {
      shared += 1;
      pool.splice(at, 1);
    }
  }
  const dice = (2 * shared) / (left.length + right.length || 1);
  return dice >= 0.66 ? dice * 0.85 : 0;
}

function score(query: string[], strong: string, weak: string): number {
  const strongWords = words(strong);
  const weakWords = words(weak);
  let total = 0;
  for (const word of query) {
    const best = Math.max(0, ...strongWords.map((w) => similarity(word, w) * 3), ...weakWords.map((w) => similarity(word, w)));
    total += best;
  }
  return total;
}

export function searchKnowledge<P extends ProductFact, A extends AnswerFact>(query: string, products: P[], answers: A[], limit = 6) {
  const all = words(query);
  const useful = all.filter((w) => !FILLER.has(w));
  const terms = useful.length > 0 ? useful : all;
  const rank = <T>(items: T[], strong: (t: T) => string, weak: (t: T) => string) => {
    const scored = items.map((item) => ({ item, points: score(terms, strong(item), weak(item)) })).filter((s) => s.points >= 0.8);
    const best = Math.max(0, ...scored.map((s) => s.points));
    return scored
      .filter((s) => s.points >= best * 0.45)
      .sort((a, b) => b.points - a.points)
      .slice(0, limit)
      .map((s) => s.item);
  };
  return {
    products: rank(products, (p) => `${p.name} ${p.aliases}`, (p) => `${p.category} ${p.description}`),
    answers: rank(answers, (a) => `${a.question} ${a.aliases}`, (a) => a.answer),
  };
}

const DIGIT_BLOCKS = [0x0966, 0x0c66]; // Hindi and Telugu zero

/**
 * Indian phone numbers: "+91 90000 00000", "090000 00000", Hindi and Telugu digits all become the same 10 digits.
 * Anything with too many or too few digits is refused, so the shop does not get a number it cannot call.
 */
export function cleanPhone(raw: string): string | null {
  const ascii = raw.normalize('NFKC').replace(/\p{Nd}/gu, (ch) => {
    const code = ch.codePointAt(0)!;
    const base = DIGIT_BLOCKS.find((start) => code >= start && code <= start + 9);
    return base === undefined ? ch : String(code - base);
  });
  if (/[^\d\s()+.-]/.test(ascii)) return null;
  const digits = ascii.replace(/\D/g, '');
  if (ascii.trim().startsWith('+') && !digits.startsWith('91')) return null;
  return /^(?:0|91|0091)?(\d{10})$/.exec(digits)?.[1] ?? null;
}
