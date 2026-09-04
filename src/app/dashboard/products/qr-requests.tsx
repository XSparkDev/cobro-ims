'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  declineQrRequestAction,
  generateQrCodesAction,
  type QrRequestView,
} from '@/app/dashboard/labels/actions';

/**
 * The admin's side of Request QR: what the floor has asked for, and the one
 * click that answers it.
 *
 * Fulfilling generates the requested quantity and closes the request in the
 * same action, so the two can't drift into "codes made but the request
 * still showing as outstanding" - which would have someone generate them
 * twice.
 *
 * Renders nothing at all when the queue is empty rather than an empty-state
 * card: this sits above the catalogue's own content, and a permanent "no
 * requests" panel would push the actual page down to make room for the
 * absence of news.
 */
export function QrRequests({ requests }: { requests: QrRequestView[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (requests.length === 0) return null;

  async function fulfill(request: QrRequestView) {
    setBusyId(request.id);
    setError(null);
    setDone(null);
    try {
      const res = await generateQrCodesAction(request.productId, request.quantity, request.id);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setDone(res.message);
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function decline(request: QrRequestView) {
    setBusyId(request.id);
    setError(null);
    setDone(null);
    try {
      const res = await declineQrRequestAction(request.id);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setDone(`Declined the request for ${request.productSku}.`);
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-accent/40 bg-accent/[0.08] p-5">
      <h2 className="mb-1 font-display text-[1.05rem] font-medium text-text">
        {requests.length} QR request{requests.length === 1 ? '' : 's'} waiting
      </h2>
      <p className="mb-4 text-[0.83rem] text-text-muted">
        Raised from Overview by staff who need labels. Generating here makes the codes and closes
        the request in one step - then print them from Product labels.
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
                {r.quantity.toLocaleString()} × {r.productSku}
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
                onClick={() => void decline(r)}
                className="rounded-lg border border-accent/30 px-3 py-2 text-[0.8rem] font-semibold text-text-muted transition-colors hover:border-danger/60 hover:text-danger-text disabled:opacity-50"
              >
                Decline
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void fulfill(r)}
                className="rounded-lg bg-accent px-3 py-2 text-[0.8rem] font-bold text-ink transition-colors hover:bg-accent-hover disabled:opacity-60"
              >
                {busyId === r.id ? 'Generating…' : `Generate ${r.quantity}`}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
