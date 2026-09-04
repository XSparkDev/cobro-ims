'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { requestQrCodesAction } from '@/app/dashboard/labels/actions';
import { showSuccessToast } from '@/components/success-toast';
import type { Product } from '@/lib/domain/inventory';

/**
 * "Request QR's" - lodging an ask for labels, for everyone who can't generate
 * them (generating is the admin-only Product catalogue's job; see
 * products/qr-cell.tsx). Nothing is minted here: this writes a request that
 * an admin sees on the catalogue and fulfils.
 *
 * It asks WHICH product rather than assuming the one currently selected in
 * the movement form. The two are unrelated in practice - noticing you're
 * low on labels for cement while posting a movement for rebar is the normal
 * case, not an edge one - and silently filing the request against whatever
 * the form happened to be showing would be wrong in a way nobody would
 * catch until the labels arrived for the wrong item.
 */
export function RequestQrButton({
  products,
  defaultProductId,
}: {
  products: Product[];
  /** Pre-selects the product already in the movement form, if any - a starting point, still changeable. */
  defaultProductId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState(defaultProductId ?? '');
  const [quantity, setQuantity] = useState('10');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const sortedProducts = [...products].sort((a, b) => a.name.localeCompare(b.name));

  async function submit() {
    if (!productId) {
      setError('Choose which product you need QR codes for.');
      return;
    }
    const qty = Math.trunc(Number(quantity));
    if (!Number.isFinite(qty) || qty < 1) {
      setError('Enter how many you need.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await requestQrCodesAction(productId, qty, note);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setOpen(false);
      setNote('');
      showSuccessToast(`${qty.toLocaleString()} QR code${qty === 1 ? '' : 's'} requested successfully.`);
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
          setProductId(defaultProductId ?? '');
        }}
        className="mx-auto flex h-9 w-full max-w-[220px] items-center justify-center gap-1.5 rounded-lg border border-accent/30 bg-surface-2 px-4 text-[0.85rem] font-semibold text-accent-strong transition-colors hover:bg-accent/10"
      >
        <QrIcon />
        Request QR&apos;s
      </button>

      {/*
        A real dialog rather than the popover this used to be. A popover
        anchored inside the form's grid was clipped by the surrounding
        scroll containers on narrow screens - the reason some of its
        controls couldn't be tapped on a phone at all - and it has to hold a
        product picker now, which needs the room.
      */}
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Request QR codes"
            onClick={() => setOpen(false)}
            className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-left"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl border border-accent/[0.14] bg-surface"
            >
              <div className="flex items-start justify-between gap-4 border-b border-accent/[0.14] px-5 py-4">
                <div>
                  <h2 className="font-display text-[1.05rem] font-medium text-text">Request QR codes</h2>
                  <p className="text-[0.83rem] text-text-muted">
                    An admin generates and prints them from the Product catalogue.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close request dialog"
                  className="rounded-lg px-2 py-1 text-text-faint transition-colors hover:bg-neutral-soft hover:text-accent-strong"
                >
                  ✕
                </button>
              </div>

              <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4">
                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.75rem] font-semibold text-text-muted">Which product</span>
                  <select
                    value={productId}
                    disabled={busy}
                    onChange={(e) => setProductId(e.target.value)}
                    className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-2.5 text-[0.9rem] text-text outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
                  >
                    <option value="" disabled>
                      Choose a product…
                    </option>
                    {sortedProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} - {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.75rem] font-semibold text-text-muted">How many</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={500}
                    value={quantity}
                    disabled={busy}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-2.5 text-[0.95rem] tabular-nums text-text outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.75rem] font-semibold text-text-muted">
                    Note <span className="font-normal text-text-faint">(optional)</span>
                  </span>
                  <input
                    type="text"
                    value={note}
                    disabled={busy}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      void submit();
                    }}
                    placeholder="e.g. for Friday's delivery"
                    className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-2.5 text-[0.9rem] text-text outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
                  />
                </label>

                {error && (
                  <p role="alert" className="text-[0.8rem] text-danger-text">
                    {error}
                  </p>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit()}
                  className="mt-1 w-full rounded-lg bg-accent px-4 py-2.5 text-[0.88rem] font-bold text-ink transition-colors hover:bg-accent-hover disabled:opacity-60"
                >
                  {busy ? 'Sending…' : 'Send request'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

    </>
  );
}

function QrIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" className="h-4 w-4">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM19 19h2v2h-2M14 21h1" strokeLinecap="round" />
    </svg>
  );
}

