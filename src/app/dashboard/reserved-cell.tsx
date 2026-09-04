'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  getReservationDetailAction,
  type ReservationDetail,
} from '@/app/dashboard/reserved-actions';
import { releaseReservationAction } from '@/app/dashboard/reserve-actions';
import { ScanSessionPanel } from '@/app/dashboard/scan-session-panel';
import { showSuccessToast } from '@/components/success-toast';

/**
 * The "Reserved" figure in the Store ledger, as a click-through.
 *
 * A bare number here is the least useful cell on the page: it tells you
 * stock is spoken for but not by whom, so the follow-up is always a trip to
 * the Requisitions page to work it out by hand. Clicking resolves it to the
 * actual holders - approved requisitions and manual holds - and lets a
 * manual one be released.
 *
 * Rows with nothing reserved render as plain text - there is no panel worth
 * opening for a zero, and making them look clickable would be a lie.
 *
 * Kept deliberately short. This panel used to open with two paragraphs
 * explaining that reserved stock is still counted in on-hand and stock
 * value, and another explaining seeded opening balances. Both were true and
 * neither was what someone standing at a shelf opened it to find out: what,
 * where, how much. The figure is now the biggest thing on the screen.
 */
export function ReservedCell({
  productId,
  warehouseId,
  quantityReserved,
}: {
  productId: string;
  warehouseId: string;
  quantityReserved: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<ReservationDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  /**
   * The hold currently being released, and the scan session standing between
   * the operator and the ledger change. Releasing means the physical stock
   * leaves the shelf, so it is not a bare button any more: the units have to
   * be identified by their own codes first - see scan-session-panel.tsx.
   */
  const [releasing, setReleasing] = useState<{ reservationId: string; quantity: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  async function openPanel() {
    setOpen(true);
    setLoading(true);
    setReleaseError(null);
    try {
      setDetail(await getReservationDetailAction(productId, warehouseId, quantityReserved));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Runs once the operator has scanned the units out (or accepted that some
   * are missing). Re-reads the whole panel rather than removing the row
   * locally: the ledger's reserved total has just changed too, and showing a
   * list that no longer adds up to the header figure would be worse than a
   * brief reload.
   */
  async function completeRelease() {
    if (!releasing || !detail?.ok) return;
    setReleasingId(releasing.reservationId);
    setReleaseError(null);
    try {
      const res = await releaseReservationAction(releasing.reservationId);
      if (!res.ok) {
        setReleaseError(res.message);
        return;
      }
      showSuccessToast(`${releasing.quantity.toLocaleString()} ${detail.unitOfMeasure} released successfully.`);
      setReleasing(null);
      setDetail(
        await getReservationDetailAction(
          productId,
          warehouseId,
          Math.max(0, quantityReserved - releasing.quantity)
        )
      );
      router.refresh();
    } finally {
      setReleasingId(null);
    }
  }

  if (quantityReserved <= 0) {
    return <span className="text-text-muted">0</span>;
  }

  return (
    <>
      <button
        type="button"
        onClick={openPanel}
        title="See who holds this stock"
        className="rounded px-1.5 py-0.5 font-semibold text-accent-strong underline decoration-dotted underline-offset-4 transition-colors hover:bg-accent/10"
      >
        {quantityReserved.toLocaleString()}
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reserved stock detail"
          onClick={() => setOpen(false)}
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-left"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-accent/[0.14] bg-surface"
          >
            <div className="flex items-start justify-between gap-4 border-b border-accent/[0.14] px-5 py-4">
              <div className="min-w-0">
                <h2 className="font-display text-[1.05rem] font-medium text-text">Reserved stock</h2>
                <p className="truncate text-[0.83rem] text-text-muted">
                  {loading || !detail?.ok ? 'Who this stock is promised to.' : `${detail.productSku} at ${detail.warehouseCode}`}
                </p>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close reserved stock detail"
                className="-mt-1 -mr-1 flex h-10 w-10 flex-none items-center justify-center rounded-lg text-[1.05rem] text-text-faint transition-colors hover:bg-neutral-soft hover:text-accent-strong"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto px-5 py-4">
              {loading && <p className="text-[0.85rem] text-text-muted">Loading…</p>}

              {!loading && detail && !detail.ok && (
                <p className="text-[0.85rem] text-danger-text">{detail.message}</p>
              )}

              {!loading && detail?.ok && (
                <div className="flex flex-col gap-4">
                  {/* What, where, how much - and the figure large enough to read at a glance. */}
                  <div className="rounded-xl border border-accent/[0.14] bg-surface-2 p-4">
                    <div className="text-[0.9rem] font-semibold text-text">{detail.productName}</div>
                    <div className="font-mono-brand text-[0.75rem] text-text-faint">{detail.productSku}</div>
                    <div className="mt-2 text-[0.82rem] text-text-muted">
                      Location:{' '}
                      <span className="text-text">
                        {detail.warehouseCode} - {detail.warehouseName}
                      </span>
                    </div>
                    <div className="mt-3 border-t border-accent/[0.08] pt-3">
                      <div className="text-[0.7rem] font-semibold uppercase tracking-wide text-text-faint">
                        Reserved
                      </div>
                      <div className="font-display text-[2rem] font-bold leading-tight tabular-nums text-accent-strong">
                        {detail.totalReserved.toLocaleString()}{' '}
                        <span className="font-body text-[1rem] font-semibold text-text-muted">
                          {detail.unitOfMeasure}
                        </span>
                      </div>
                    </div>
                  </div>

                  {detail.holders.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-[0.78rem] font-semibold uppercase tracking-wide text-text-faint">
                        Held by {detail.holders.length} {detail.holders.length === 1 ? 'party' : 'parties'}
                      </h3>
                      {releaseError && (
                        <p role="alert" className="mb-2 text-[0.8rem] text-danger-text">
                          {releaseError}
                        </p>
                      )}
                      <ul className="flex flex-col gap-2">
                        {detail.holders.map((h) => (
                          <li
                            key={h.reservationId ?? h.orderNumber}
                            className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-3"
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <span className="flex items-center gap-2">
                                <span className="font-mono-brand text-[0.85rem] font-semibold text-accent-strong">
                                  {h.orderNumber}
                                </span>
                                {/* Which kind of hold this is, said plainly - the two release very differently. */}
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[0.62rem] font-semibold uppercase tracking-wide ${
                                    h.kind === 'manual'
                                      ? 'bg-accent/15 text-accent-strong'
                                      : 'bg-neutral-soft text-text-muted'
                                  }`}
                                >
                                  {h.kind === 'manual' ? 'Manual' : 'Requisition'}
                                </span>
                              </span>
                              <span className="text-[0.85rem] font-semibold text-text">
                                {h.quantity.toLocaleString()} {detail.unitOfMeasure}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-col gap-0.5 text-[0.8rem] text-text-muted">
                              <span>
                                {h.kind === 'manual' ? 'Held for ' : 'Requested by '}
                                <span className="text-text">{h.departmentName}</span>
                              </span>
                              {h.note && <span className="italic">“{h.note}”</span>}
                            </div>
                            {h.kind === 'manual' && h.reservationId && (
                              <button
                                type="button"
                                disabled={releasingId !== null}
                                onClick={() =>
                                  setReleasing({ reservationId: h.reservationId!, quantity: h.quantity })
                                }
                                className="mt-2 rounded-lg border border-accent/30 px-2.5 py-1 text-[0.75rem] font-semibold text-text-muted transition-colors hover:border-danger/60 hover:text-danger-text disabled:opacity-50"
                              >
                                {releasingId === h.reservationId ? 'Releasing…' : 'Release hold'}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/*
                    Seeded opening balances have no requisition to link to.
                    One line saying so, rather than the paragraph that used
                    to explain how the demo dataset was built.
                  */}
                  {detail.unattributed > 0 && (
                    <p className="text-[0.8rem] text-text-faint">
                      <span className="font-semibold text-text-muted">
                        {detail.unattributed.toLocaleString()} {detail.unitOfMeasure}
                      </span>{' '}
                      is opening-balance stock with no requisition behind it.
                    </p>
                  )}

                  <a href="/dashboard/sales" className="text-[0.83rem] text-accent-strong hover:underline">
                    Open Requisitions →
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/*
        Releasing is a physical movement, so it goes through the same scanner
        the rest of the app uses: the units leaving the shelf are identified
        by their own codes (camera or typed) before the hold is lifted.
      */}
      {releasing && detail?.ok && (
        <ScanSessionPanel
          title="Release stock"
          subtitle={`${detail.productSku} at ${detail.warehouseCode}`}
          intro="Scan each unit leaving the shelf. Nothing is released until you press Release."
          productId={productId}
          productSku={detail.productSku}
          expected={releasing.quantity}
          unitOfMeasure={detail.unitOfMeasure}
          doneLabel="Release"
          completing={releasingId !== null}
          shortfallTitle="Some units aren't accounted for"
          shortfallBody={(scanned, missing) =>
            `Expecting ${releasing.quantity.toLocaleString()} ${detail.unitOfMeasure} of ${detail.productSku}, but ${scanned.toLocaleString()} ${
              scanned === 1 ? 'was' : 'were'
            } scanned - ${missing.toLocaleString()} missing. Releasing puts the whole ${releasing.quantity.toLocaleString()} ${
              detail.unitOfMeasure
            } hold back, or keep scanning to find the rest.`
          }
          shortfallConfirmLabel={() => `Release all ${releasing.quantity.toLocaleString()} anyway`}
          onClose={() => setReleasing(null)}
          onComplete={() => void completeRelease()}
        />
      )}
    </>
  );
}
