'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  resolveStockRequestAction,
  type StockRequestView,
} from '@/app/dashboard/reserve-actions';

/**
 * The admin's side of "Request" on the Inventory manager: stock somebody
 * needs that the shelf couldn't supply.
 *
 * Unlike the QR queue next to it, fulfilling this can't be done in one
 * click - getting stock in means a purchase order or a transfer, which are
 * their own workflows. So the two actions here are honest about that:
 * "Mark as sorted" closes the request once the stock has actually been
 * arranged elsewhere, and "Decline" closes it when it won't be. Neither
 * pretends to move stock.
 */
export function StockRequests({ requests }: { requests: StockRequestView[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (requests.length === 0) return null;

  async function resolve(request: StockRequestView, status: 'fulfilled' | 'declined') {
    setBusyId(request.id);
    setError(null);
    setDone(null);
    try {
      const res = await resolveStockRequestAction(request.id, status);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setDone(`${res.message} (${request.productSku})`);
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-danger/40 bg-danger/[0.06] p-5">
      <h2 className="mb-1 font-display text-[1.05rem] font-medium text-text">
        {requests.length} stock request{requests.length === 1 ? '' : 's'} waiting
      </h2>
      <p className="mb-4 text-[0.83rem] text-text-muted">
        Raised from the Inventory manager where nothing was free to reserve - somebody needs stock
        the shelf doesn&apos;t have. Getting it in is a purchase order or a transfer; close the
        request here once that&apos;s arranged.
      </p>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-[0.82rem] text-danger-text">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="mb-3 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[0.82rem] text-accent-strong">
          {done}
        </p>
      )}

      <ul className="flex flex-col gap-2">
        {requests.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/[0.14] bg-surface px-4 py-3"
          >
            <div className="min-w-0">
              <div className="text-[0.9rem] font-semibold text-text">
                {r.quantity.toLocaleString()} {r.unitOfMeasure} × {r.productSku}
                {r.warehouseCode && (
                  <span className="font-normal text-text-muted"> for {r.warehouseCode}</span>
                )}
              </div>
              <div className="text-[0.8rem] text-text-muted">{r.productName}</div>
              <div className="mt-0.5 text-[0.78rem] text-text-faint">
                Asked by {r.requestedByName} on {new Date(r.requestedAt).toLocaleString('en-ZA')}
              </div>
              {r.note && <div className="mt-0.5 text-[0.78rem] italic text-text-muted">“{r.note}”</div>}
            </div>
            <div className="flex flex-none items-center gap-2">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(r, 'declined')}
                className="rounded-lg border border-accent/30 px-3 py-2 text-[0.8rem] font-semibold text-text-muted transition-colors hover:border-danger/60 hover:text-danger-text disabled:opacity-50"
              >
                Decline
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(r, 'fulfilled')}
                className="rounded-lg bg-accent px-3 py-2 text-[0.8rem] font-bold text-ink transition-colors hover:bg-accent-hover disabled:opacity-60"
              >
                {busyId === r.id ? 'Saving…' : 'Mark as sorted'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
