import { Download } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { formatRupees } from '../lib/format';
import { callCode, downloadOrderPdf, orderStatus, pdfName, type OrderSummary } from '../lib/orderPdf';

/** The customer's own order, shown during and after the call. */
export function CustomerOrder({ order, ended, wantsPdf, onWantsPdf, pdf, email }: { order: OrderSummary; email?: ReactNode; ended: boolean; wantsPdf: boolean; onWantsPdf: (value: boolean) => void; pdf: 'none' | 'saved' | 'failed' }) {
  const [error, setError] = useState(false);
  const download = () => {
    setError(false);
    downloadOrderPdf(order).catch(() => setError(true));
  };
  return (
    <section className="summary" aria-label="Your order" aria-live="polite">
      <div className="spread"><h3>Order {order.orderNo}</h3><span className="small muted">Call ID {callCode(order.callId)}</span></div>
      <p className="small" style={{ marginTop: 4 }}>{orderStatus(order.stage)}</p>
      <table className="order-items">
        <tbody>{order.items.map((i, n) => <tr key={n}><td>{i.quantity} × {i.name}{i.offerText && <span className="offer-text">{i.offerText}</span>}</td><td>{i.priceInr === null ? '' : formatRupees(i.priceInr * i.quantity)}</td></tr>)}</tbody>
        {order.totalInr !== null && <tfoot><tr><th scope="row">Total</th><td>{formatRupees(order.totalInr)}</td></tr></tfoot>}
      </table>
      {!ended ? (
        <label className="check small"><input type="checkbox" checked={wantsPdf} onChange={(e) => onWantsPdf(e.target.checked)} /><span>Save this as a PDF when the call ends. The file is named <strong>{pdfName(order)}</strong>. It comes from {order.shop.name} and is safe to open.</span></label>
      ) : (
        <>
          <p className="small muted">{pdf === 'saved' ? <>We saved <strong>{pdfName(order)}</strong> on your device. </> : ''}It is a summary from {order.shop.name}, not a bill. Please do not pay anyone because of it.</p>
          <button className="btn wide" style={{ marginTop: 12 }} onClick={download}><Download size={18} strokeWidth={1.7} />Download PDF</button>
          {(error || pdf === 'failed') && <p className="small" role="alert" style={{ color: 'var(--bad)', marginTop: 8 }}>The PDF could not be saved. Please take a screenshot of this order.</p>}
        </>
      )}
      {email}
    </section>
  );
}
