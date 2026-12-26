import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CopyButton } from './ui';

/** The call link, the website button and a QR code to print, for the shop or for one product. */
export function ShareCall({ slug, product }: { slug: string; product?: { id: string; name: string } }) {
  const [image, setImage] = useState<string | null>(null);
  const link = `${window.location.origin}/call/${slug}${product ? `?product=${product.id}` : ''}`;
  const button = `<a href="${link}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#2563EB;color:#fff;font:600 16px sans-serif;text-decoration:none">Call us</a>`;
  useEffect(() => {
    let stopped = false;
    void import('qrcode')
      .then((qr) => qr.toDataURL(link, { width: 720, margin: 3, errorCorrectionLevel: 'M' }))
      .then((url) => !stopped && setImage(url))
      .catch(() => {}); // The link and the button still work.
    return () => { stopped = true; };
  }, [link]);
  return (
    <div className="share">
      <div className="grow stack">
        <code className="code">{button}</code>
        <div className="row"><CopyButton text={button} label="Copy button code" /><CopyButton text={link} label="Copy link" /></div>
      </div>
      {image && (
        <figure>
          <img src={image} alt={`QR code that opens ${link}`} width={150} height={150} />
          <a className="btn compact" href={image} download={`call-${slug}${product ? `-${product.id.slice(-6)}` : ''}.png`}><Download size={16} strokeWidth={1.7} />QR code</a>
        </figure>
      )}
    </div>
  );
}
