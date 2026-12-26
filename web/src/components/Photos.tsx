import { ChevronLeft, ChevronRight, ImagePlus, Star, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getToken, messageOf, api, serverUrl, type Product, type ShownProduct } from '../lib/api';
import { formatRupees } from '../lib/format';
import { MAX_PHOTOS, photoUrl, shrinkPhoto } from '../lib/photos';
import { Dialog, ErrorNote } from './ui';

/** Photos that can be swiped, or moved with the arrows and small pictures. */
export function Gallery({ ids, name }: { ids: string[]; name: string }) {
  const strip = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const key = ids.join();
  useEffect(() => { setAt(0); strip.current?.scrollTo({ left: 0 }); }, [key]);
  if (ids.length === 0) return null;
  const go = (index: number) => {
    const next = Math.max(0, Math.min(ids.length - 1, index));
    strip.current?.scrollTo({ left: next * strip.current.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return (
    <div className="gallery" role="group" aria-label={`Photos of ${name}`}>
      <div className="gallery-main">
        <div className="gallery-strip" ref={strip} tabIndex={0} onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}>
          {ids.map((id, i) => <img key={id} src={photoUrl(id)} alt={`${name}, photo ${i + 1} of ${ids.length}`} loading={i === 0 ? 'eager' : 'lazy'} decoding="async" />)}
        </div>
        {at > 0 && <button type="button" className="gallery-arrow left" aria-label="Photo before" onClick={() => go(at - 1)}><ChevronLeft size={22} /></button>}
        {at < ids.length - 1 && <button type="button" className="gallery-arrow right" aria-label="Next photo" onClick={() => go(at + 1)}><ChevronRight size={22} /></button>}
      </div>
      {ids.length > 1 && (
        <div className="gallery-small">
          {ids.map((id, i) => <button type="button" key={id} aria-label={`Show photo ${i + 1}`} aria-pressed={i === at} onClick={() => go(i)}><img src={photoUrl(id, true)} alt="" /></button>)}
        </div>
      )}
    </div>
  );
}

/** One product as the customer sees it. */
export function ProductCard({ product }: { product: ShownProduct }) {
  return (
    <div className="product-card">
      <Gallery ids={product.photos} name={product.name} />
      <div>
        <h3>{product.name}</h3>
        <p className="price"><strong className="num">{formatRupees(product.priceInr)}</strong>{product.listPriceInr !== null && <s className="muted num">{formatRupees(product.listPriceInr)}</s>}{!product.available && <span className="muted">Out of stock now</span>}</p>
        {product.offerText && <p className="offer-text">{product.offerText}</p>}
        {product.description && <p className="muted small">{product.description}</p>}
      </div>
    </div>
  );
}

/** The admin adds, sorts and deletes the photos of one product. */
export function PhotoEditor({ product, onClose, onChanged }: { product: Product; onClose: () => void; onChanged: () => Promise<void> }) {
  const [ids, setIds] = useState(product.photos);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const work = async (label: string, run: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(null);
    await onChanged();
  };
  const add = (files: File[]) => work('Adding', async () => {
    let now = ids;
    const free = MAX_PHOTOS - now.length;
    for (const [i, file] of files.slice(0, free).entries()) {
      setBusy(`Adding ${i + 1} of ${Math.min(files.length, free)}`);
      const res = await fetch(`${serverUrl()}/api/shop/products/${product.id}/photos`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${getToken()}` }, body: await shrinkPhoto(file) })
        .catch(() => { throw new Error('We cannot reach the server. Please check your internet and try again.'); });
      const data = (await res.json().catch(() => null)) as { id?: string; error?: string } | null;
      if (!res.ok || !data?.id) throw new Error(data?.error ?? 'The photo was not saved. Please try again.');
      now = [...now, data.id];
      setIds(now);
    }
    if (files.length > free) throw new Error(`A product can have up to ${MAX_PHOTOS} photos. ${files.length - free} left out.`);
  });
  const remove = (id: string) => work('Deleting', async () => { await api('DELETE', `/shop/photos/${id}`); setIds((old) => old.filter((x) => x !== id)); });
  const makeMain = (id: string) => work('Saving', async () => {
    const next = [id, ...ids.filter((x) => x !== id)];
    await api('PUT', `/shop/products/${product.id}/photos`, { body: { ids: next } });
    setIds(next);
  });
  return (
    <Dialog title={`Photos of ${product.name}`} onClose={onClose}>
      <p>Customers see these on the call page. The first photo is also used in receipts and emails. Use only your own photos, or photos you may use.</p>
      <ul className="photo-grid">
        {ids.map((id, i) => (
          <li key={id}>
            <img src={photoUrl(id, true)} alt={`Photo ${i + 1}`} />
            <div className="spread">
              {i === 0 ? <span className="small muted">Main photo</span> : <button type="button" className="icon-btn" disabled={busy !== null} aria-label={`Make photo ${i + 1} the main photo`} title="Make main photo" onClick={() => void makeMain(id)}><Star size={18} strokeWidth={1.6} /></button>}
              <button type="button" className="icon-btn" disabled={busy !== null} aria-label={`Delete photo ${i + 1}`} onClick={() => void remove(id)}><Trash2 size={18} strokeWidth={1.6} /></button>
            </div>
          </li>
        ))}
        {ids.length < MAX_PHOTOS && (
          <li>
            <label className="file-drop">
              <ImagePlus size={28} strokeWidth={1.4} />
              <strong>{busy ?? 'Add photos'}</strong>
              <span className="small muted">{ids.length} of {MAX_PHOTOS}</span>
              <input className="sr" type="file" accept="image/*" multiple disabled={busy !== null} onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length > 0) void add(files); }} />
            </label>
          </li>
        )}
      </ul>
      <ErrorNote>{error}</ErrorNote>
      <div className="dialog-foot"><button type="button" className="btn primary" disabled={busy !== null} onClick={onClose}>Done</button></div>
    </Dialog>
  );
}
