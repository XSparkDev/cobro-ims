'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  getReserveContextAction,
  requestStockAction,
  reserveStockAction,
  type ReserveContext,
} from '@/app/dashboard/reserve-actions';
import { NoticeDialog } from '@/app/dashboard/scan-movement';
import { showSuccessToast } from '@/components/success-toast';

/**
 * The Inventory manager's hold-or-ask control. One button, two jobs, chosen
 * by whether there is anything left to hold:
 *
 *   - Stock free  -> "Reserve": put a hold on some of it.
 *   - Nothing free -> "Request": ask for more, which writes a stock request
 *     an admin picks up (see requestStockAction). Offering "Reserve" on a
 *     shelf with nothing spare is offering an action that can only be
 *     refused, and the operator's real intent at that moment is almost
 *     always "we need more of this".
 *
 * Which one it is can't be known until the row's real figures are fetched,
 * so the button opens the dialog and the dialog decides - the label is
 * driven by `availableToReserve` from the server, not guessed from the
 * table's reserved column.
 *
 * Asking for MORE than is free is the third case, and it is not an error:
 * "I need 15" on a shelf with 12 spare is a completely normal thing to want.
 * Rather than refusing it, the dialog holds the 12 and offers to raise a
 * request for the 3 - see `excessConfirm` below.
 */
export function ReserveCell({
  productId,
  warehouseId,
  /** From the table row, so the button can say "Request" before the dialog has fetched anything. */
  availableToReserve,
}: {
  productId: string;
  warehouseId: string;
  availableToReserve: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ctx, setCtx] = useState<ReserveContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The in-dialog compact confirmation: what was actually held, and asked for. */
  const [done, setDone] = useState<{ reserved: number; requested: number } | null>(null);
  /**
   * Set when the operator asks for more than is free. Holds the split the
   * second dialog is asking them to approve - never a guess, always
   * `available` and `wanted - available` from the server's own figure.
   */
  const [excessConfirm, setExcessConfirm] = useState<{ reserve: number; excess: number } | null>(null);

  /*
    Requesting mode is decided from the row's figure for the button label,
    then re-decided from the server's figure once the dialog has loaded -
    the two agree in practice, and if they don't, the server wins.
  */
  const isRequesting = ctx?.ok ? ctx.availableToReserve <= 0 : availableToReserve <= 0;

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  async function openDialog() {
    setOpen(true);
    setLoading(true);
    setError(null);
    setDone(null);
    setExcessConfirm(null);
    setQuantity('');
    setNote('');
    try {
      setCtx(await getReserveContextAction(productId, warehouseId));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Places the hold, and - when the operator approved it - the request for
   * whatever the shelf couldn't cover.
   *
   * Two existing actions called in sequence rather than a new combined one:
   * reserving moves the ledger and is permissioned as such, requesting
   * touches no stock at all, and folding them together would mean one of
   * those two rules having to bend. If the reserve fails the request is
   * never attempted, which is the right order - there is no point asking
   * for the excess over a hold that didn't happen.
   */
  async function placeHold(reserveQty: number, excessQty: number) {
    if (!ctx?.ok) return;
    setBusy(true);
    setError(null);
    try {
      const res = await reserveStockAction({
        productId,
        warehouseId,
        quantity: reserveQty,
        // No department picker any more - a hold belongs to whoever placed
        // it, and the server takes the name from the session, not from here.
        customerId: null,
        reservedForName: ctx.currentUserName,
        note: note || null,
      });
      if (!res.ok) {
        setError(res.message);
        setExcessConfirm(null);
        return;
      }

      let requested = 0;
      if (excessQty > 0) {
        const req = await requestStockAction({
          productId,
          warehouseId,
          quantity: excessQty,
          note: note || null,
        });
        // The hold is already placed at this point, so a failed request is
        // reported without pretending the whole thing failed.
        if (req.ok) requested = excessQty;
        else setError(`Held ${reserveQty.toLocaleString()} ${ctx.unitOfMeasure}, but the request for the rest failed: ${req.message}`);
      }

      const unit = ctx.unitOfMeasure;
      showSuccessToast(
        requested > 0
          ? `${reserveQty.toLocaleString()} ${unit} reserved and ${requested.toLocaleString()} ${unit} requested.`
          : `${reserveQty.toLocaleString()} ${unit} reserved successfully.`
      );

      // The ledger's On hand / Reserved figures on the page behind this
      // dialog are now stale - refresh the server data rather than leaving
      // the table disagreeing with the hold just placed.
      router.refresh();

      if (excessConfirm) {
        // Came through the "more than is free" question: both dialogs close
        // and the toast is the confirmation, as asked for.
        setExcessConfirm(null);
        setOpen(false);
      } else {
        setDone({ reserved: reserveQty, requested });
      }
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!ctx?.ok) return;
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      setError(isRequesting ? 'Enter how many you need.' : 'Enter how many to reserve.');
      return;
    }

    if (isRequesting) {
      setBusy(true);
      setError(null);
      try {
        const res = await requestStockAction({ productId, warehouseId, quantity: qty, note: note || null });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        showSuccessToast(`${qty.toLocaleString()} ${ctx.unitOfMeasure} requested successfully.`);
        setDone({ reserved: 0, requested: qty });
        router.refresh();
      } finally {
        setBusy(false);
      }
      return;
    }

    /*
      More than the shelf has. Not an error - hold what's there and offer to
      ask for the rest. The reservation itself is never allowed to exceed
      `availableToReserve`; the excess only ever becomes a request.
    */
    if (qty > ctx.availableToReserve) {
      setError(null);
      setExcessConfirm({ reserve: ctx.availableToReserve, excess: qty - ctx.availableToReserve });
      return;
    }

    await placeHold(qty, 0);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void openDialog()}
        title={
          availableToReserve > 0
            ? 'Hold some of this stock in your name'
            : 'Nothing free to hold - ask for more of this stock'
        }
        className="w-full rounded-lg border border-accent/30 bg-surface-2 px-2.5 py-1 text-[0.76rem] font-semibold text-accent-strong transition-colors hover:bg-accent/10"
      >
        {availableToReserve > 0 ? 'Reserve' : 'Request'}
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={isRequesting ? 'Request stock' : 'Reserve stock'}
          onClick={() => setOpen(false)}
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-left"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl border border-accent/[0.14] bg-surface"
          >
            {/*
              The ✕ is pinned to the top-right corner of the header row and
              sized as its own square, rather than being a small glyph
              sharing baseline alignment with a two-line title - which is
              what left it floating mid-header and awkward to hit on a
              phone. `items-start` on the row plus `-mr-1 -mt-1` pulls it
              into the corner it belongs in.
            */}
            <div className="flex items-start justify-between gap-3 border-b border-accent/[0.14] px-5 py-4">
              <div className="min-w-0">
                <h2 className="font-display text-[1.05rem] font-medium text-text">
                  {isRequesting ? 'Request stock' : 'Reserve stock'}
                </h2>
                <p className="truncate text-[0.83rem] text-text-muted">
                  {ctx?.ok ? `${ctx.productSku} at ${ctx.warehouseCode}` : 'Loading…'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={isRequesting ? 'Close request dialog' : 'Close reserve dialog'}
                className="-mt-1 -mr-1 flex h-10 w-10 flex-none items-center justify-center rounded-lg text-[1.05rem] text-text-faint transition-colors hover:bg-neutral-soft hover:text-accent-strong"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto px-5 py-4">
              {loading && <p className="text-[0.85rem] text-text-muted">Loading…</p>}

              {!loading && ctx && !ctx.ok && (
                <p className="text-[0.85rem] text-danger-text">{ctx.message}</p>
              )}

              {/*
                The compact confirmation: what, where, and how much - with
                the quantity as the biggest thing on the screen. It replaced
                a full sentence ("Reserved 12 ton of AGG-19MM at DBN-FAC
                for…"), which buried the one number the person who just
                pressed the button is checking.
              */}
              {!loading && ctx?.ok && done && (
                <div className="flex flex-col gap-3">
                  <div className="rounded-xl border border-accent/[0.14] bg-surface-2 p-4">
                    <div className="text-[0.9rem] font-semibold text-text">{ctx.productName}</div>
                    <div className="font-mono-brand text-[0.75rem] text-text-faint">{ctx.productSku}</div>
                    <div className="mt-2 text-[0.82rem] text-text-muted">
                      Location:{' '}
                      <span className="text-text">
                        {ctx.warehouseCode} - {ctx.warehouseName}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-x-8 gap-y-3 border-t border-accent/[0.08] pt-3">
                      {done.reserved > 0 && (
                        <BigFigure label="Reserved" value={done.reserved} unit={ctx.unitOfMeasure} />
                      )}
                      {done.requested > 0 && (
                        <BigFigure label="Requested" value={done.requested} unit={ctx.unitOfMeasure} />
                      )}
                    </div>
                  </div>
                  {error && (
                    <p role="alert" className="text-[0.8rem] text-danger-text">
                      {error}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="w-full rounded-lg bg-accent px-4 py-2.5 text-[0.85rem] font-bold text-ink transition-colors hover:bg-accent-hover"
                  >
                    Done
                  </button>
                </div>
              )}

              {!loading && ctx?.ok && !done && (
                <div className="flex flex-col gap-3">
                  {/* The three numbers that make "how many?" answerable, in the product's own unit. */}
                  <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-accent/15 bg-accent/10">
                    <Stat label="On hand" value={ctx.quantityOnHand.toLocaleString()} unit={ctx.unitOfMeasure} />
                    <Stat label="Already held" value={ctx.quantityReserved.toLocaleString()} unit={ctx.unitOfMeasure} />
                    <Stat
                      label="Free to hold"
                      value={ctx.availableToReserve.toLocaleString()}
                      unit={ctx.unitOfMeasure}
                      strong
                    />
                  </div>

                  {isRequesting && (
                    <p className="rounded-xl border border-accent/40 bg-accent/[0.08] px-4 py-3 text-[0.82rem] leading-snug text-text-muted">
                      All {ctx.quantityOnHand.toLocaleString()} {ctx.unitOfMeasure} at {ctx.warehouseCode} are
                      already held, so there is nothing to reserve. Say how much you need and an admin
                      will pick it up.
                    </p>
                  )}

                  {!isRequesting && !ctx.canReserve && (
                    <p className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-[0.82rem] text-danger-text">
                      Your role can see who holds this stock, but not place a hold on it.
                    </p>
                  )}

                  <label className="flex flex-col gap-1.5">
                    <span className="text-[0.75rem] font-semibold text-text-muted">
                      How many ({ctx.unitOfMeasure})
                    </span>
                    {/*
                      No `max` any more: asking for more than is free is a
                      supported answer now (it becomes a hold plus a
                      request), and a max attribute would have the browser
                      silently refuse the very number this flow exists for.
                    */}
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="any"
                      value={quantity}
                      disabled={busy || (!isRequesting && !ctx.canReserve)}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder={
                        isRequesting
                          ? `How much ${ctx.unitOfMeasure} do you need?`
                          : `Up to ${ctx.availableToReserve.toLocaleString()} free`
                      }
                      className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-2.5 text-[1rem] tabular-nums text-text outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
                    />
                  </label>

                  {/*
                    Who it's for used to be a department picker (plus a
                    free-text "Someone else…") on desktop only. Both are
                    gone: a hold is recorded against the person placing it,
                    on every screen, which is what the floor actually does
                    and what the phone already did.
                  */}
                  {!isRequesting && (
                    <p className="text-[0.78rem] text-text-faint">Held in your name ({ctx.currentUserName}).</p>
                  )}

                  <label className="flex flex-col gap-1.5">
                    <span className="text-[0.75rem] font-semibold text-text-muted">
                      Note <span className="font-normal text-text-faint">(optional)</span>
                    </span>
                    <input
                      type="text"
                      value={note}
                      disabled={busy || (!isRequesting && !ctx.canReserve)}
                      onChange={(e) => setNote(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        void submit();
                      }}
                      placeholder={isRequesting ? 'What it’s needed for' : 'What it’s being held for'}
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
                    disabled={busy || (!isRequesting && !ctx.canReserve)}
                    onClick={() => void submit()}
                    className="mt-1 w-full rounded-lg bg-accent px-4 py-2.5 text-[0.88rem] font-bold text-ink transition-colors hover:bg-accent-hover disabled:opacity-60"
                  >
                    {busy
                      ? isRequesting
                        ? 'Sending…'
                        : 'Reserving…'
                      : isRequesting
                        ? 'Send request'
                        : 'Reserve this stock'}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/*
            Rides ON TOP of the reserve dialog (NoticeDialog is z-[70] to
            this one's z-50) rather than replacing its contents, so the
            quantity that prompted the question is still there behind it.
            Same neutral dialog the scan screens use for "already counted"
            and short counts - this is a question, not a failure.
          */}
          {excessConfirm && ctx?.ok && (
            <NoticeDialog
              title={`Only ${excessConfirm.reserve.toLocaleString()} ${ctx.unitOfMeasure} are available`}
              body={`Reserve ${excessConfirm.reserve.toLocaleString()} ${ctx.unitOfMeasure} and request ${excessConfirm.excess.toLocaleString()} ${ctx.unitOfMeasure} more?`}
              confirmLabel={`Yes, request ${excessConfirm.excess.toLocaleString()}`}
              cancelLabel="No"
              onConfirm={() => void placeHold(excessConfirm.reserve, excessConfirm.excess)}
              onCancel={() => void placeHold(excessConfirm.reserve, 0)}
            />
          )}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, unit, strong = false }: { label: string; value: string; unit: string; strong?: boolean }) {
  return (
    <div className="bg-surface-2 px-3 py-2.5">
      <div className="text-[0.64rem] font-semibold uppercase tracking-wide text-text-faint">{label}</div>
      <div className={`mt-0.5 text-[0.95rem] font-bold tabular-nums ${strong ? 'text-accent-strong' : 'text-text'}`}>
        {value}
      </div>
      <div className="text-[0.66rem] text-text-faint">{unit}</div>
    </div>
  );
}

/** The confirmation's headline number - big enough to read across a warehouse aisle. */
function BigFigure({ label, value, unit }: { label: string; value: number; unit: string }) {
  return (
    <div>
      <div className="text-[0.7rem] font-semibold uppercase tracking-wide text-text-faint">{label}</div>
      <div className="font-display text-[2rem] font-bold leading-tight tabular-nums text-accent-strong">
        {value.toLocaleString()}{' '}
        <span className="font-body text-[1rem] font-semibold text-text-muted">{unit}</span>
      </div>
    </div>
  );
}
