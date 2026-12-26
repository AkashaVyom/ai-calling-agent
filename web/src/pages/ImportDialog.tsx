import { FileSpreadsheet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Dialog, ErrorNote, Form } from '../components/ui';
import { api, messageOf, type ImportAnswer } from '../lib/api';
import { readTable, type ImportResult } from '../lib/importProducts';

const BATCH = 1000; // The server takes this many at a time.

export interface FileKind<T> {
  title: string; what: string; help: string; sample: string; sampleName: string; path: string; batch?: number; note: string;
  read: (table: unknown[][]) => ImportResult<T>;
  columns: Array<[label: string, show: (row: T) => ReactNode]>;
}

/** Adds many things from one Excel or CSV file: first a check, then saving. */
export function ImportDialog<T>({ kind, onClose, onDone }: { kind: FileKind<T>; onClose: () => void; onDone: () => Promise<void> }) {
  const [result, setResult] = useState<ImportResult<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<ImportAnswer | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      setResult(kind.read(await readTable(file)));
    } catch (err) {
      setError(messageOf(err));
    }
  };
  const save = async () => {
    const total: ImportAnswer = { added: 0, updated: 0, problems: [] };
    const size = kind.batch ?? BATCH;
    for (let i = 0; i < result!.rows.length; i += size) {
      const part = await api<ImportAnswer>('POST', kind.path, { body: { rows: result!.rows.slice(i, i + size) } });
      total.added += part.added;
      total.updated += part.updated;
      total.problems.push(...part.problems);
    }
    setSaved(total);
    await onDone();
  };

  if (saved) {
    return (
      <Dialog title="Saved" onClose={onClose}>
        <p>{saved.added} added, {saved.updated} updated.</p>
        {saved.problems.length > 0 && <div className="note"><ul>{saved.problems.slice(0, 8).map((p) => <li key={p}>{p}</li>)}</ul>{saved.problems.length > 8 && <p>And {saved.problems.length - 8} more.</p>}</div>}
        <div className="dialog-foot"><button className="btn primary" onClick={onClose}>Done</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={kind.title} onClose={onClose}>
      {!result?.rows.length && (
        <>
          <p>Use an Excel (.xlsx) or CSV file. The first row needs the column names. {kind.help}</p>
          <p><a href={`data:text/csv;charset=utf-8,${encodeURIComponent(kind.sample)}`} download={kind.sampleName}>Download a sample file</a></p>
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
        <Form action={`Save ${result.rows.length} ${kind.what}`} busyText="Saving" onSubmit={save} extra={<button type="button" className="btn" onClick={() => setResult(null)}>Choose another file</button>}>
          <div className="preview" tabIndex={0} aria-label="Rows in the file">
            <table>
              <thead><tr>{kind.columns.map(([label]) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{result.rows.slice(0, 100).map((r, i) => <tr key={i}>{kind.columns.map(([label, show]) => <td key={label}>{show(r)}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <p className="small muted">{result.rows.length > 100 && 'Showing the first 100. '}{kind.note}</p>
        </Form>
      )}
    </Dialog>
  );
}
