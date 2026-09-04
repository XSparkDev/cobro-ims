'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { generateQrCodesAction } from '@/app/dashboard/labels/actions';

/**
 * The Product catalogue's QR control: a popover asking how many codes to
 * MAKE for this product, then a straight generate. After a successful
 * generate it offers a link to Product labels pre-filled to that quantity,
 * so printing is one click away rather than a fresh trip through the
 * Product / Copies form there.
 *
 * Generating lives here, on the admin-only catalogue, and nowhere else.
 * Overview's QR button is a viewer for codes that already exist
 * (dashboard/qr-view-cell.tsx) and Overview's Request QR only lodges an ask
 * (request-qr-button.tsx) - three buttons that all say "QR" but do three
 * different things, split by who is allowed to do them.
 */
export function QrCell({ productId, sku, available }: { productId: string; sku: string; available: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState('10');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  async function submit() {
    const qty = Math.trunc(Number(quantity));
    if (!Number.isFinite(qty) || qty < 1) {
      setError('Enter a quantity of at least 1.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await generateQrCodesAction(productId, qty);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setGenerated(qty);
      // Keeps the "QR (n)" count on the row honest without a manual reload.
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setError(null);
          setGenerated(null);
        }}
        className="text-[0.78rem] font-semibold text-accent-strong hover:underline"
      >
        QR ({available})
      </button>

      {/*
        A portalled dialog, not the popover this used to be. This button
        lives in a table cell whose scroll container is `overflow-x-auto`,
        and that clips in BOTH axes - so an absolutely-positioned panel hung
        off the cell was cut off by the container, taking its quantity field
        and Generate button with it on any screen narrow enough to make the
        table scroll. Portalling to the body puts it outside every clipping
        ancestor there is.
      */}
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Generate QR codes"
            onClick={() => setOpen(false)}
            className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-left"
          >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs rounded-2xl border border-accent/30 bg-surface p-5 text-left"
          >
            {generated !== null ? (
              <>
                <p role="status" className="text-[0.82rem] text-text">
                  Generated {generated} unique QR code{generated === 1 ? '' : 's'} for {sku}.
                </p>
                <a
                  href={`/dashboard/labels?productId=${productId}&qty=${generated}`}
                  className="mt-2.5 inline-flex items-center gap-1.5 text-[0.8rem] font-semibold text-accent-strong underline underline-offset-2 hover:no-underline"
                >
                  Print them now
                </a>
              </>
            ) : (
              <>
                <p className="mb-1 text-[0.82rem] font-semibold text-text">Generate QR codes</p>
                <p className="mb-2.5 text-[0.75rem] text-text-muted">
                  {available.toLocaleString()} already available for {sku}. How many more?
                </p>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={200}
                  value={quantity}
                  disabled={busy}
                  onChange={(e) => setQuantity(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    void submit();
                  }}
                  className="w-full rounded-lg border border-accent/[0.14] bg-surface-2 px-3 py-2 text-[0.9rem] tabular-nums text-text outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
                />
                {error && (
                  <p role="alert" className="mt-2 text-[0.75rem] text-danger-text">
                    {error}
                  </p>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit()}
                  className="mt-2.5 w-full rounded-lg bg-accent px-3 py-2 text-[0.8rem] font-bold text-ink transition-colors hover:bg-accent-hover disabled:opacity-60"
                >
                  {busy ? 'Generating…' : 'Generate'}
                </button>
              </>
            )}
          </div>
          </div>,
          document.body
        )}
    </>
  );
}
