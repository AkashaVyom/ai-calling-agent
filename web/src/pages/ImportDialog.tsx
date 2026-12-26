import { FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';
import { Dialog, ErrorNote, Form } from '../components/ui';
import { api, messageOf } from '../lib/api';
import { formatRupees } from '../lib/format';
import { readProductFile, SAMPLE_CSV, type ImportResult } from '../lib/importProducts';

const BATCH = 1000; // The server takes this many at a time.

export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ added: number; updated: number } | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      setResult(await readProductFile(file));
    } catch (err) {
      setError(messageOf(err));
    }
  };
  const save = async () => {
    const total = { added: 0, updated: 0 };
    for (let i = 0; i < result!.rows.length; i += BATCH) {
      const part = await api<typeof total>('POST', '/shop/products/import', { body: { rows: result!.rows.slice(i, i + BATCH) } });
      total.added += part.added;
      total.updated += part.updated;
    }
    setSaved(total);
    await onDone();
  };

  if (saved) {
    return (
      <Dialog title="Products saved" onClose={onClose}>
        <p>{saved.added} added, {saved.updated} updated.</p>
        <div className="dialog-foot"><button className="btn primary" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Add products from Excel" onClose={onClose}>
      {!result?.rows.length && (
        <>
          <p>Use an Excel (.xlsx) or CSV file. The first row needs the column names. Name and Price are a must. Category, Other names, Details and In stock are optional.</p>
          <p><a href={`data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE_CSV)}`} download="dhwani-products-sample.csv">Download a sample file</a></p>
          <label className="file-drop">
            <FileSpreadsheet size={30} strokeWidth={1.4} />
            <strong>Choose a file</strong>
            <span className="small muted">Nothing is saved until you check it.</span>
            <input className="sr" type="file" accept=".xlsx,.csv" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </>
      )}
      <ErrorNote>{error}</ErrorNote>
      {result && result.problems.length > 0 && (
        <div className="note" role="alert">
          <strong>{result.problems.length} {result.problems.length === 1 ? 'row has a problem' : 'rows have problems'} and will be left out</strong>
          <ul>{result.problems.slice(0, 6).map((p) => <li key={p.line}>Row {p.line}: {p.text}</li>)}</ul>
          {result.problems.length > 6 && <p>And {result.problems.length - 6} more.</p>}
        </div>
      )}
      {result && result.rows.length > 0 && (
        <Form action={`Save ${result.rows.length} products`} busyText="Saving" onSubmit={save} extra={<button type="button" className="btn" onClick={() => setResult(null)}>Choose another file</button>}>
          <div className="preview" tabIndex={0} aria-label="Products in the file">
            <table>
              <thead><tr><th>Name</th><th>Price</th><th>Category</th><th>Stock</th></tr></thead>
              <tbody>{result.rows.slice(0, 100).map((r, i) => <tr key={i}><td>{r.name}</td><td className="num">{formatRupees(r.priceInr)}</td><td>{r.category}</td><td>{r.inStock ? 'Yes' : 'No'}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="small muted">{result.rows.length > 100 && 'Showing the first 100. '}If a product with the same name is already there, it is updated.</p>
        </Form>
      )}
    </Dialog>
  );
}
