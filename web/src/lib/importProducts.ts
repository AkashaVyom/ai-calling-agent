export interface ProductRow { name: string; aliases: string; category: string; priceInr: number; description: string; inStock: boolean; stock?: number }
export interface AnswerRow { question: string; answer: string; aliases: string }
export interface OfferRow { product: string; offer: { type: 'FIXED_PRICE' | 'PERCENT_OFF'; value: number; minQty: number; from: string; until: string } }
export interface ImportResult<T = ProductRow> { rows: T[]; problems: Array<{ line: number; text: string }> }

const COLUMNS: Record<Exclude<keyof ProductRow, 'stock'>, string[]> = {
  name: ['name', 'product', 'product name', 'item', 'item name'],
  priceInr: ['price', 'price in rupees', 'rate', 'mrp', 'amount', 'cost', 'selling price', 'price inr'],
  category: ['category', 'type', 'group'],
  aliases: ['other names', 'also called', 'aliases', 'telugu name', 'local name'],
  description: ['details', 'description', 'about', 'notes'],
  inStock: ['in stock', 'stock', 'available', 'availability', 'quantity', 'stock count'],
};
const clean = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

/** Reads CSV with quotes, commas or semicolons, and both kinds of line ends. */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '');
  const first = body.split(/\r?\n/, 1)[0] ?? '';
  const separator = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === separator) { rows.at(-1)!.push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += ch;
  }
  rows.at(-1)!.push(cell.replace(/\r$/, ''));
  return rows;
}

function readPrice(raw: string): number | null {
  const plain = raw.replace(/₹|rs\.?|inr|\/-|,|\s/gi, '');
  if (!/^\d+(\.0+)?$/.test(plain)) return null;
  const price = Number(plain);
  return price <= 100_000_000 ? price : null;
}
function readStock(raw: string): boolean | null {
  const value = raw.toLowerCase();
  if (value === '' || /^(yes|y|true|in stock|available|ఉంది|है)$/.test(value)) return true;
  if (/^(no|n|false|out of stock|out|not available|sold out|లేదు|नहीं)$/.test(value)) return false;
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) > 0 : null; // A stock count also works.
}

/** Checks every row and says exactly which line has a problem, instead of guessing. */
export function readProducts(table: unknown[][]): ImportResult {
  const lines = table.map((cells, index) => ({ line: index + 1, cells: cells.map(clean) })).filter((l) => l.cells.some(Boolean));
  const header = lines.shift();
  const column = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, names]) => [key, header?.cells.findIndex((c) => names.includes(c.toLowerCase().replace(/[()₹*]/g, '').trim())) ?? -1])
  ) as Record<keyof typeof COLUMNS, number>;
  if (column.name < 0 || column.priceInr < 0) {
    return { rows: [], problems: [{ line: header?.line ?? 1, text: 'The first row must have the column names. At least "Name" and "Price" are needed.' }] };
  }
  const result: ImportResult = { rows: [], problems: [] };
  for (const { line, cells } of lines) {
    const get = (key: keyof typeof COLUMNS) => (column[key] < 0 ? '' : (cells[column[key]] ?? ''));
    const name = get('name');
    const price = readPrice(get('priceInr'));
    const inStock = readStock(get('inStock'));
    const counted = /^\d{1,7}(\.0+)?$/.test(get('inStock')) ? Number(get('inStock')) : undefined; // A number becomes the counted stock.
    const problem =
      !name ? 'The name is missing.'
      : name.length > 150 ? 'The name is too long.'
      : price === null ? `"${get('priceInr') || 'empty'}" is not a price in full rupees.`
      : inStock === null ? `Stock must be a number, Yes or No, not "${get('inStock')}".`
      : [name, get('aliases')].some((t) => t.includes('\uFFFD')) ? 'Some letters are broken. Save the file as Excel (.xlsx) and try again.'
      : null;
    if (problem) result.problems.push({ line, text: problem });
    else result.rows.push({ name, priceInr: price!, inStock: counted === undefined ? inStock! : true, ...(counted === undefined ? {} : { stock: counted }), category: get('category').slice(0, 80) || 'General', aliases: get('aliases').slice(0, 500), description: get('description').slice(0, 1000) });
  }
  if (result.rows.length === 0 && result.problems.length === 0) result.problems.push({ line: 2, text: 'There are no products under the column names.' });
  return result;
}

type Column = [key: string, names: string[], label: string];

/** Finds the columns by their names, in any sequence. */
function findColumns(table: unknown[][], needed: Column[], optional: Column[]) {
  const lines = table.map((cells, index) => ({ line: index + 1, raw: cells, cells: cells.map(clean) })).filter((l) => l.cells.some(Boolean));
  const header = lines.shift();
  const names = header?.cells.map((c) => c.toLowerCase().replace(/[()₹*%]/g, '').trim()) ?? [];
  const at = new Map([...needed, ...optional].map(([key, words]) => [key, names.findIndex((n) => words.includes(n))]));
  const missing = needed.filter(([key]) => at.get(key)! < 0).map(([, , label]) => label);
  const rows = lines.map(({ line, raw, cells }) => ({ line, get: (key: string) => cells[at.get(key)!] ?? '', raw: (key: string) => raw[at.get(key)!] }));
  return { rows, problem: missing.length > 0 ? { line: header?.line ?? 1, text: `The first row must have the column names. We did not find: ${missing.join(', ')}.` } : null };
}

export function readAnswers(table: unknown[][]): ImportResult<AnswerRow> {
  const { rows, problem } = findColumns(table, [['q', ['question', 'questions'], 'Question'], ['a', ['answer', 'answers', 'reply'], 'Answer']], [['w', ['other words', 'other names', 'aliases'], 'Other words']]);
  if (problem) return { rows: [], problems: [problem] };
  const result: ImportResult<AnswerRow> = { rows: [], problems: [] };
  for (const { line, get } of rows) {
    const [question, answer] = [get('q'), get('a')];
    const text = !question ? 'The question is missing.' : !answer ? 'The answer is missing.' : question.length > 300 ? 'The question is too long.' : answer.length > 1500 ? 'The answer is too long.' : null;
    if (text) result.problems.push({ line, text });
    else result.rows.push({ question, answer, aliases: get('w').slice(0, 500) });
  }
  return result;
}

/** Excel gives real dates. In a CSV we take 2026-12-31 and the Indian way, 31/12/2026. */
function readDay(raw: unknown): string | null {
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  const text = clean(raw);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const indian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const [y, m, d] = iso ? [iso[1]!, iso[2]!, iso[3]!] : indian ? [indian[3]!, indian[2]!, indian[1]!] : [];
  if (!y) return null;
  const day = `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
  const check = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(check.getTime()) && check.toISOString().startsWith(day) ? day : null;
}

export function readOffers(table: unknown[][]): ImportResult<OfferRow> {
  const { rows, problem } = findColumns(
    table,
    [['product', ['product', 'product name', 'name', 'item'], 'Product'], ['from', ['from', 'start', 'first day', 'start date'], 'From'], ['until', ['until', 'end', 'last day', 'end date', 'to'], 'Until']],
    [['price', ['offer price', 'price'], ''], ['percent', ['discount', 'percent', 'percent off', 'discount percent'], ''], ['min', ['minimum quantity', 'min quantity', 'minimum', 'min qty'], '']]
  );
  if (problem) return { rows: [], problems: [problem] };
  const result: ImportResult<OfferRow> = { rows: [], problems: [] };
  for (const { line, get, raw } of rows) {
    const price = get('price');
    // Excel saves 10% as 0.1.
    const percentText = get('percent').replace('%', '').trim();
    const percent = typeof raw('percent') === 'number' && (raw('percent') as number) < 1 ? Math.round((raw('percent') as number) * 100) : Number(percentText);
    const value = price ? readPrice(price) : percent;
    const [from, until] = [readDay(raw('from')), readDay(raw('until'))];
    const minQty = Number(get('min') || 1);
    const text =
      !get('product') ? 'The product is missing.'
      : Boolean(price) === Boolean(percentText) ? 'Fill in either Offer price or Discount, not both.'
      : value === null || !Number.isInteger(value) || value < 1 ? 'The offer must be a full number.'
      : !price && value > 90 ? 'A discount can be up to 90 percent.'
      : !from || !until ? 'Dates must look like 31/12/2026.'
      : until < from ? 'The last day is before the first day.'
      : !Number.isInteger(minQty) || minQty < 1 ? 'The minimum quantity must be a full number.'
      : null;
    if (text) result.problems.push({ line, text });
    else result.rows.push({ product: get('product'), offer: { type: price ? 'FIXED_PRICE' : 'PERCENT_OFF', value: value!, minQty, from: from!, until: until! } });
  }
  return result;
}

export async function readTable(file: File): Promise<unknown[][]> {
  if (file.size > 5 * 1024 * 1024) throw new Error('This file is too big. Please use a file up to 5 MB.');
  if (/\.xlsx$/i.test(file.name)) {
    const { default: readXlsxFile } = await import('read-excel-file/browser');
    try {
      return await firstSheet(readXlsxFile, file);
    } catch {
      throw new Error('We could not read this Excel file. Please save it again as .xlsx and try once more.');
    }
  }
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  throw new Error('Please choose an Excel (.xlsx) or CSV file.');
}

/** Newer versions of the reader return every sheet, older ones only the first. */
async function firstSheet(read: (file: File) => Promise<unknown>, file: File): Promise<unknown[][]> {
  const result = (await read(file)) as Array<unknown[] | { data: unknown[][] }>;
  const first = result[0];
  return first && !Array.isArray(first) ? first.data : (result as unknown[][]);
}

export const SAMPLE_CSV = `\uFEFFName,Price,Category,Other names,Details,Stock
Teakwood 3-Seater Sofa,42000,Living Room,"couch, సోఫా, सोफा",Solid teak frame,5
Office Chair,8900,Office,"kurchi, కుర్చీ, कुर्सी",Mesh back,No
`;
export const SAMPLE_ANSWERS = `\uFEFFQuestion,Answer,Other words
Do you offer home delivery?,"Yes, within the city. Our staff will tell you the charge.","shipping, డెలివరీ, डिलीवरी"
Do you take EMI?,"Yes, on orders above 10,000 rupees.",instalment
`;
export const SAMPLE_OFFERS = `\uFEFFProduct,Offer price,Discount,Minimum quantity,From,Until
Teakwood 3-Seater Sofa,38000,,1,01/01/2027,15/01/2027
Office Chair,,10%,5,01/01/2027,31/01/2027
`;
