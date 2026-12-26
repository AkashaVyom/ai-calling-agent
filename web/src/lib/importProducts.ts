export interface ProductRow { name: string; aliases: string; category: string; priceInr: number; description: string; inStock: boolean }
export interface ImportResult { rows: ProductRow[]; problems: Array<{ line: number; text: string }> }

const COLUMNS: Record<keyof ProductRow, string[]> = {
  name: ['name', 'product', 'product name', 'item', 'item name'],
  priceInr: ['price', 'price in rupees', 'rate', 'mrp', 'amount', 'cost', 'selling price', 'price inr'],
  category: ['category', 'type', 'group'],
  aliases: ['other names', 'also called', 'aliases', 'telugu name', 'local name'],
  description: ['details', 'description', 'about', 'notes'],
  inStock: ['in stock', 'stock', 'available', 'availability'],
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
  ) as Record<keyof ProductRow, number>;
  if (column.name < 0 || column.priceInr < 0) {
    return { rows: [], problems: [{ line: header?.line ?? 1, text: 'The first row must have the column names. At least "Name" and "Price" are needed.' }] };
  }
  const result: ImportResult = { rows: [], problems: [] };
  for (const { line, cells } of lines) {
    const get = (key: keyof ProductRow) => (column[key] < 0 ? '' : (cells[column[key]] ?? ''));
    const name = get('name');
    const price = readPrice(get('priceInr'));
    const inStock = readStock(get('inStock'));
    const problem =
      !name ? 'The name is missing.'
      : name.length > 150 ? 'The name is too long.'
      : price === null ? `"${get('priceInr') || 'empty'}" is not a price in full rupees.`
      : inStock === null ? `In stock must be Yes or No, not "${get('inStock')}".`
      : [name, get('aliases')].some((t) => t.includes('\uFFFD')) ? 'Some letters are broken. Save the file as Excel (.xlsx) and try again.'
      : null;
    if (problem) result.problems.push({ line, text: problem });
    else result.rows.push({ name, priceInr: price!, inStock: inStock!, category: get('category').slice(0, 80) || 'General', aliases: get('aliases').slice(0, 500), description: get('description').slice(0, 1000) });
  }
  if (result.rows.length === 0 && result.problems.length === 0) result.problems.push({ line: 2, text: 'There are no products under the column names.' });
  return result;
}

export async function readProductFile(file: File): Promise<ImportResult> {
  if (file.size > 5 * 1024 * 1024) throw new Error('This file is too big. Please use a file up to 5 MB.');
  if (/\.xlsx$/i.test(file.name)) {
    const { default: readXlsxFile } = await import('read-excel-file/browser');
    try {
      return readProducts(await firstSheet(readXlsxFile, file));
    } catch {
      throw new Error('We could not read this Excel file. Please save it again as .xlsx and try once more.');
    }
  }
  if (/\.csv$/i.test(file.name)) return readProducts(parseCsv(await file.text()));
  throw new Error('Please choose an Excel (.xlsx) or CSV file.');
}

/** Newer versions of the reader return every sheet, older ones only the first. */
async function firstSheet(read: (file: File) => Promise<unknown>, file: File): Promise<unknown[][]> {
  const result = (await read(file)) as Array<unknown[] | { data: unknown[][] }>;
  const first = result[0];
  return first && !Array.isArray(first) ? first.data : (result as unknown[][]);
}

export const SAMPLE_CSV = `\uFEFFName,Price,Category,Other names,Details,In stock
Teakwood 3-Seater Sofa,42000,Living Room,"couch, సోఫా, सोफा",Solid teak frame,Yes
Office Chair,8900,Office,"kurchi, కుర్చీ, कुर्सी",Mesh back,No
`;
