import { useState } from 'react';
import { Dialog, Empty, ErrorNote, Loading } from '../components/ui';
import { api, messageOf, type Product } from '../lib/api';
import { formatRupees } from '../lib/format';
import { useData } from '../lib/hooks';
import { photoUrl } from '../lib/photos';

/** Staff choose a product, and it opens with its photos on the customer's screen. */
export function ShowProduct({ callId, onClose }: { callId: string; onClose: () => void }) {
  const { data, error, reload } = useData<{ products: Product[] }>('/shop/products');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const products = (data?.products ?? []).filter((p) => p.isActive && `${p.name} ${p.aliases} ${p.category}`.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => Number(b.photos.length > 0) - Number(a.photos.length > 0));
  const show = async (p: Product) => {
    setProblem(null);
    try {
      await api('POST', `/calls/${callId}/staff/show`, { body: { productId: p.id } });
      setShown(p.id);
    } catch (err) {
      setProblem(messageOf(err));
    }
  };
  return (
    <Dialog title="Show a product" onClose={onClose}>
      <p>It opens on the customer's screen at once, with its photos and price.</p>
      <input className="input" type="search" placeholder="Search products" aria-label="Search products" value={search} onChange={(e) => setSearch(e.target.value)} />
      <ErrorNote>{problem}</ErrorNote>
      {!data ? <Loading error={error} retry={() => void reload()} /> : products.length === 0 ? <Empty title="Nothing matches">Try another word.</Empty> : (
        <ul className="list pick">
          {products.slice(0, 40).map((p) => (
            <li key={p.id} className="item">
              {p.photos[0] ? <img className="thumb" src={photoUrl(p.photos[0], true)} alt="" /> : <span className="thumb" aria-hidden="true" />}
              <div className="grow"><p className="item-title">{p.name}</p><p className="item-text">{formatRupees(p.priceInr)}{p.photos.length === 0 && ', no photos'}</p></div>
              <button type="button" className="btn compact" aria-label={`Show ${p.name}`} onClick={() => void show(p)}>{shown === p.id ? 'On screen' : 'Show'}</button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
