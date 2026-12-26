import { Boxes, FileSpreadsheet, Images, Pencil, Plus, QrCode, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Confirm, Dialog, Empty, ErrorNote, Field, Form, Loading } from '../components/ui';
import { api, messageOf, type Answer, type Product } from '../lib/api';
import { formatRupees } from '../lib/format';
import { useData, useTitle } from '../lib/hooks';
import { readAnswers, readProducts, SAMPLE_ANSWERS, SAMPLE_CSV, type AnswerRow, type ProductRow } from '../lib/importProducts';
import { PhotoEditor } from '../components/Photos';
import { photoUrl } from '../lib/photos';
import { ShareCall } from '../components/ShareCall';
import { useLive, useShopChanges } from '../staff/StaffLive';
import { ImportDialog, type FileKind } from './ImportDialog';
import { StockDialog } from './StockDialog';

const PRODUCT_FILE: FileKind<ProductRow> = {
  title: 'Add products from Excel', what: 'products', path: '/shop/products/import', sample: SAMPLE_CSV, sampleName: 'dhwani-products-sample.csv', read: readProducts,
  help: 'Name and Price are a must. Category, Other names, Details and Stock are optional. Stock can be a number, or Yes or No.',
  note: 'If a product with the same name is already there, it is updated.',
  columns: [['Name', (r) => r.name], ['Price', (r) => formatRupees(r.priceInr)], ['Category', (r) => r.category], ['Stock', (r) => r.stock ?? (r.inStock ? 'Yes' : 'No')]],
};
const ANSWER_FILE: FileKind<AnswerRow> = {
  title: 'Add answers from Excel', what: 'answers', path: '/shop/answers/import', batch: 500, sample: SAMPLE_ANSWERS, sampleName: 'dhwani-answers-sample.csv', read: readAnswers,
  help: 'Question and Answer are a must. Other words is optional.', note: 'If the same question is already there, its answer is updated.',
  columns: [['Question', (r) => r.question], ['Answer', (r) => r.answer]],
};

const matches = (search: string, ...texts: string[]) => texts.join(' ').toLowerCase().includes(search.trim().toLowerCase());

function Actions({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="item-actions">
      <button className="icon-btn" aria-label={`Edit ${name}`} onClick={onEdit}><Pencil size={18} strokeWidth={1.6} /></button>
      <button className="icon-btn" aria-label={`Delete ${name}`} onClick={onDelete}><Trash2 size={18} strokeWidth={1.6} /></button>
    </div>
  );
}
function UseSwitch({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>The AI may tell customers about this</span></label>;
}

const NEW_PRODUCT = { name: '', aliases: '', category: '', priceInr: '', description: '', isActive: true, inStock: true, lowStockAt: 3, featured: false };
type EditedProduct = Pick<Product, 'name' | 'aliases' | 'category' | 'description' | 'isActive' | 'inStock' | 'lowStockAt' | 'featured'> & { id?: string; priceInr: string; stock?: number | null };

export function ProductsPage() {
  useTitle('Products');
  const { user } = useLive();
  const isAdmin = user.role === 'ADMIN';
  const { data, error, reload, setData } = useData<{ products: Product[] }>('/shop/products');
  useShopChanges(['products'], reload);
  const [photosOf, setPhotosOf] = useState<string | null>(null);
  const [counting, setCounting] = useState<Product | null>(null);
  const [sharing, setSharing] = useState<Product | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<EditedProduct | null>(null);
  const [deleting, setDeleting] = useState<Product | null>(null);
  const [importing, setImporting] = useState(false);
  const [stockError, setStockError] = useState<string | null>(null);
  const add = isAdmin && (
    <div className="row">
      <button className="btn" onClick={() => setImporting(true)}><FileSpreadsheet size={18} strokeWidth={1.7} />Add from Excel</button>
      <button className="btn primary" onClick={() => setEditing(NEW_PRODUCT)}><Plus size={18} />Add product</button>
    </div>
  );
  const changeStock = async (product: Product) => {
    const show = (inStock: boolean) => setData((old) => old && { products: old.products.map((p) => (p.id === product.id ? { ...p, inStock } : p)) });
    setStockError(null);
    show(!product.inStock);
    try {
      await api('PATCH', `/shop/products/${product.id}/stock`, { body: { inStock: !product.inStock } });
    } catch (err) {
      show(product.inStock);
      setStockError(messageOf(err));
    }
  };
  const shown = data?.products.filter((p) => matches(search, p.name, p.aliases, p.category)) ?? [];
  const save = async () => {
    const { id, name, aliases, category, description, isActive, inStock, lowStockAt, featured, priceInr } = editing!;
    const body = { name, aliases, category, description, isActive, inStock, lowStockAt, featured, priceInr };
    const saved = await api<{ product?: { id: string } }>(id ? 'PUT' : 'POST', `/shop/products${id ? `/${id}` : ''}`, { body });
    setEditing(null);
    await reload();
    if (saved.product) setPhotosOf(saved.product.id); // A new product: its photos come next.
  };
  return (
    <>
      <div className="page-head"><div><h1>Products</h1><p>The AI tells customers only these products, prices and stock. Tap the stock button when something runs out.</p></div>{data && data.products.length > 0 && add}</div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.products.length === 0 ? <Empty title="No products yet" action={add}>{isAdmin ? 'Add your first product, so the AI can answer price questions.' : 'Your shop admin can add products.'}</Empty>
        : (
          <>
            <input className="input" type="search" placeholder="Search products" aria-label="Search products" value={search} onChange={(e) => setSearch(e.target.value)} style={{ marginBottom: 16 }} />
            <ErrorNote>{stockError}</ErrorNote>
            <ul className="list">
              {shown.map((p) => (
                <li key={p.id} className={`item product ${p.isActive ? '' : 'off'}`}>
                  {p.photos[0] && <img className="thumb" src={photoUrl(p.photos[0], true)} alt="" loading="lazy" />}
                  <div className="grow">
                    <p className="item-title">{p.name}{!p.isActive && ' (hidden from AI)'}</p>
                    <p className="item-text">{[p.category, p.description].filter(Boolean).join('. ')}</p>
                    {p.offers.map((o) => <p key={o.text} className="offer-text">{o.text}</p>)}
                    {p.stock !== null && <p className="item-text"><strong className={p.free! <= p.lowStockAt ? 'low' : ''}>{p.free} free</strong>{p.held > 0 && `, ${p.held} kept for orders`}{p.oldCount && '. Please count again'}</p>}
                    {p.aliases && <p className="item-text">Also called: {p.aliases}</p>}
                  </div>
                  <strong className="num" style={{ whiteSpace: 'nowrap' }}>{formatRupees(p.priceInr)}</strong>
                  <button className={`stock ${p.inStock ? 'yes' : 'no'}`} role="switch" aria-checked={p.inStock} aria-label={`${p.name} in stock`} onClick={() => void changeStock(p)}>{p.inStock ? 'In stock' : 'Out of stock'}</button>
                  <div className="item-actions">
                    {isAdmin && <button className="icon-btn" aria-label={`Photos of ${p.name}`} title={`Photos, ${p.photos.length} of 5`} onClick={() => setPhotosOf(p.id)}><Images size={18} strokeWidth={1.6} /></button>}
                    <button className="icon-btn" aria-label={`Count stock of ${p.name}`} title="Count stock" onClick={() => setCounting(p)}><Boxes size={18} strokeWidth={1.6} /></button>
                    <button className="icon-btn" aria-label={`Call link of ${p.name}`} title="Call link" onClick={() => setSharing(p)}><QrCode size={18} strokeWidth={1.6} /></button>
                  </div>
                  {isAdmin && <Actions name={p.name} onEdit={() => setEditing({ ...p, priceInr: String(p.priceInr) })} onDelete={() => setDeleting(p)} />}
                </li>
              ))}
            </ul>
            {shown.length === 0 && <Empty title="Nothing matches">Try another word.</Empty>}
          </>
        )}
      {editing && (
        <Dialog title={editing.id ? 'Edit product' : 'Add product'} onClose={() => setEditing(null)}>
          <Form action="Save product" busyText="Saving" onSubmit={save}>
            <Field label="Product name">{(p) => <input {...p} required maxLength={150} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />}</Field>
            <Field label="Other names (optional)" hint="Words your customers use, in any language. For example: chair, kurchi, కుర్చీ, कुर्सी">{(p) => <input {...p} maxLength={500} value={editing.aliases} onChange={(e) => setEditing({ ...editing, aliases: e.target.value })} />}</Field>
            <div className="two">
              <Field label="Category">{(p) => <input {...p} required maxLength={80} value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} list="categories" />}</Field>
              <Field label="Price in rupees">{(p) => <input {...p} required type="number" inputMode="numeric" min={0} step={1} value={editing.priceInr} onChange={(e) => setEditing({ ...editing, priceInr: e.target.value })} />}</Field>
            </div>
            <datalist id="categories">{[...new Set(data?.products.map((p) => p.category))].map((c) => <option key={c} value={c} />)}</datalist>
            {editing.id && editing.stock != null && <Field label="Tell me when this many or fewer are left">{(p) => <input {...p} required type="number" inputMode="numeric" min={0} value={editing.lowStockAt} onChange={(e) => setEditing({ ...editing, lowStockAt: Number(e.target.value) })} />}</Field>}
            <Field label="Details (optional)">{(p) => <textarea {...p} maxLength={1000} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />}</Field>
            <UseSwitch checked={editing.isActive} onChange={(isActive) => setEditing({ ...editing, isActive })} />
            <label className="check"><input type="checkbox" checked={editing.featured} onChange={(e) => setEditing({ ...editing, featured: e.target.checked })} /><span>Show this first in receipts and on the call page</span></label>
          </Form>
        </Dialog>
      )}
      {photosOf && data?.products.some((p) => p.id === photosOf) && <PhotoEditor key={photosOf} product={data.products.find((p) => p.id === photosOf)!} onClose={() => setPhotosOf(null)} onChanged={reload} />}
      {counting && <StockDialog product={counting} isAdmin={isAdmin} onClose={() => setCounting(null)} onSaved={reload} />}
      {sharing && <Dialog title={`Calls about ${sharing.name}`} onClose={() => setSharing(null)}><p>Put this on the product's own web page, or print the QR code beside the product. Your staff and the AI see which product the customer means.</p><ShareCall slug={user.shop!.slug} product={sharing} /></Dialog>}
      {importing && <ImportDialog kind={PRODUCT_FILE} onClose={() => setImporting(false)} onDone={reload} />}
      {deleting && <Confirm title="Delete this product?" action="Delete product" onClose={() => setDeleting(null)} onConfirm={async () => { await api('DELETE', `/shop/products/${deleting.id}`); setDeleting(null); await reload(); }}>{deleting.name} will be removed, and the AI will stop mentioning it.</Confirm>}
    </>
  );
}

const NEW_ANSWER = { question: '', aliases: '', answer: '', isActive: true };

export function AnswersPage() {
  useTitle('Answers');
  const isAdmin = useLive().user.role === 'ADMIN';
  const { data, error, reload } = useData<{ answers: Answer[] }>('/shop/answers');
  const [editing, setEditing] = useState<(Omit<Answer, 'id'> & { id?: string }) | null>(null);
  const [deleting, setDeleting] = useState<Answer | null>(null);
  const [importing, setImporting] = useState(false);
  const add = isAdmin && (
    <div className="row">
      <button className="btn" onClick={() => setImporting(true)}><FileSpreadsheet size={18} strokeWidth={1.7} />Add from Excel</button>
      <button className="btn primary" onClick={() => setEditing(NEW_ANSWER)}><Plus size={18} />Add answer</button>
    </div>
  );
  const save = async () => {
    const { id, ...body } = editing!;
    await api(id ? 'PUT' : 'POST', `/shop/answers${id ? `/${id}` : ''}`, { body });
    setEditing(null);
    await reload();
  };
  return (
    <>
      <div className="page-head"><div><h1>Answers</h1><p>Common questions, such as delivery, warranty and returns. If an answer is not here, the AI offers to take a message.</p></div>{data && data.answers.length > 0 && add}</div>
      {!data ? <Loading error={error} retry={() => void reload()} />
        : data.answers.length === 0 ? <Empty title="No answers yet" action={add}>{isAdmin ? 'Add the questions your customers ask most.' : 'Your shop admin can add answers.'}</Empty>
        : (
          <ul className="list">
            {data.answers.map((a) => (
              <li key={a.id} className={`item ${a.isActive ? '' : 'off'}`}>
                <div className="grow"><p className="item-title">{a.question}{!a.isActive && ' (hidden from AI)'}</p><p className="item-text">{a.answer}</p></div>
                {isAdmin && <Actions name={a.question} onEdit={() => setEditing(a)} onDelete={() => setDeleting(a)} />}
              </li>
            ))}
          </ul>
        )}
      {editing && (
        <Dialog title={editing.id ? 'Edit answer' : 'Add answer'} onClose={() => setEditing(null)}>
          <Form action="Save answer" busyText="Saving" onSubmit={save}>
            <Field label="Question">{(p) => <input {...p} required maxLength={300} value={editing.question} onChange={(e) => setEditing({ ...editing, question: e.target.value })} />}</Field>
            <Field label="Answer" hint="Write it the way you would say it to a customer.">{(p) => <textarea {...p} required maxLength={1500} value={editing.answer} onChange={(e) => setEditing({ ...editing, answer: e.target.value })} />}</Field>
            <Field label="Other words (optional)" hint="For example: shipping, డెలివరీ, डिलीवरी">{(p) => <input {...p} maxLength={500} value={editing.aliases} onChange={(e) => setEditing({ ...editing, aliases: e.target.value })} />}</Field>
            <UseSwitch checked={editing.isActive} onChange={(isActive) => setEditing({ ...editing, isActive })} />
          </Form>
        </Dialog>
      )}
      {importing && <ImportDialog kind={ANSWER_FILE} onClose={() => setImporting(false)} onDone={reload} />}
      {deleting && <Confirm title="Delete this answer?" action="Delete answer" onClose={() => setDeleting(null)} onConfirm={async () => { await api('DELETE', `/shop/answers/${deleting.id}`); setDeleting(null); await reload(); }}>The AI will stop using it.</Confirm>}
    </>
  );
}
