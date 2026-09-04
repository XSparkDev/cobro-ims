'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CameraScanner } from '@/components/scanner/camera-scanner';
import { lookupBarcodeAction } from '@/app/dashboard/scan/actions';
import { NoticeDialog, ScanCodeRow, ScanProgress } from '@/app/dashboard/scan-movement';
import { beep } from '@/lib/ui/beep';

/** How long the code field's border stays green after a confirmed match, before it clears for the next one. */
const CONFIRM_FLASH_MS = 450;

/**
 * One scanning session over ONE product's physical codes, reused by the two
 * places that need to identify individual units rather than post a movement:
 *
 *   - "Scan to use" on the Inventory manager (qr-view-cell.tsx).
 *   - Releasing a hold (reserved-cell.tsx), where the stock physically
 *     leaves and the operator has to say WHICH units.
 *
 * Deliberately not a second scanner. It drives the same `CameraScanner` the
 * Overview scan panel and the scan station already use, the same
 * `ScanCodeRow` for typed/USB entry, the same `ScanProgress` readout and the
 * same calm `NoticeDialog` - all imported, none re-implemented. What is new
 * here is only the session: which codes have been taken, against a target
 * captured when the panel opened.
 *
 * Every scan goes through `lookupBarcodeAction(code, productId)`, which is
 * what makes this a real identification rather than a counter:
 *
 *   - a code for a different product comes back `wrongProduct` and is left
 *     untouched, so a mis-scan never consumes some other item's label;
 *   - a code already taken comes back `alreadyUsed`, which is the
 *     duplicate guard - scanning the same sticker twice moves nothing;
 *   - a real, available code is flipped to 'used' server-side the instant
 *     it resolves, so two people scanning the same shelf can't both count it.
 */
export function ScanSessionPanel({
  title,
  subtitle,
  intro,
  productId,
  productSku,
  expected,
  unitOfMeasure,
  doneLabel,
  completing = false,
  shortfallTitle,
  shortfallBody,
  shortfallConfirmLabel,
  onClose,
  onComplete,
}: {
  title: string;
  /** "CEM-42.5-50KG at DBN-FAC" - what this session is against. */
  subtitle: string;
  intro: string;
  productId: string;
  productSku: string;
  /**
   * The target, captured ONCE by the caller when the panel opened. Never
   * recomputed while scanning: the pool shrinks as this very session
   * consumes from it, so re-reading it mid-count would make the target
   * chase the progress and always read "n of n".
   */
  expected: number;
  unitOfMeasure: string;
  doneLabel: string;
  /** Caller is mid-submit - disables Done so a slow action can't be fired twice. */
  completing?: boolean;
  shortfallTitle: string;
  shortfallBody: (scanned: number, missing: number) => string;
  shortfallConfirmLabel: (scanned: number) => string;
  onClose: () => void;
  /** Called once the operator is finished (and has accepted any shortfall). */
  onComplete: (scannedCount: number) => void | Promise<void>;
}) {
  const [codes, setCodes] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [notice, setNotice] = useState<{ title: string; body: string } | null>(null);
  const [shortfall, setShortfall] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  async function handleCode(raw: string) {
    const code = raw.trim();
    if (!code || busy) return;
    setBusy(true);
    try {
      const res = await lookupBarcodeAction(code, productId);

      if (res.ok && res.product && res.product.id === productId) {
        beep(true);
        setRejected(false);
        setConfirmed(true);
        setCodes((prev) => [...prev, res.barcode]);
        setTimeout(() => {
          setTyped('');
          setConfirmed(false);
          inputRef.current?.focus();
        }, CONFIRM_FLASH_MS);
        return;
      }

      beep(false);
      setConfirmed(false);
      if (res.alreadyUsed) {
        /*
          A real code for this product, already taken in this session (or an
          earlier one). Deliberately NOT styled as a failure - the count
          simply doesn't move - so the field is left un-reddened and the
          message is a plain one-liner.
        */
        setRejected(false);
        setNotice({
          title: 'Already counted',
          body: 'This code has already been counted, so nothing was added.',
        });
      } else {
        setRejected(true);
        setNotice({
          title: 'Wrong code',
          body: `That code isn't for ${productSku}, so nothing was added. Scan a code for this item, or press ${doneLabel} to stop.`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  function requestDone() {
    if (codes.length < expected) {
      setShortfall(codes.length);
      return;
    }
    void onComplete(codes.length);
  }

  const progress = <ScanProgress scanned={codes.length} expected={expected} unit={unitOfMeasure} />;

  const panel = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      /*
        z-[60], above the Overview's own scan dialog and the Reserved-stock
        panel (both z-50) and below NoticeDialog (z-[70], which this panel
        raises over itself). Opened from the Inventory manager, this can land
        on top of either of those, and at an equal z-index which one paints
        on top would come down to DOM order.
      */
      className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 text-left"
    >
      <div className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl border border-accent/[0.14] bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-[1.05rem] font-medium text-text">{title}</h2>
            <p className="truncate text-[0.83rem] text-text-muted">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title.toLowerCase()}`}
            className="-mt-1 -mr-1 flex h-10 w-10 flex-none items-center justify-center rounded-lg text-[1.05rem] text-text-faint transition-colors hover:bg-neutral-soft hover:text-accent-strong"
          >
            ✕
          </button>
        </div>

        <p className="mt-2 mb-3 text-[0.83rem] leading-snug text-text-muted">{intro}</p>

        <ScanCodeRow
          value={typed}
          onChange={(v) => {
            setTyped(v);
            setRejected(false);
          }}
          onSubmitCode={(code) => void handleCode(code)}
          onOpenCamera={() => setCameraOpen(true)}
          confirmed={confirmed}
          rejected={rejected}
          disabled={busy || completing}
          placeholder="Type or scan the code number"
          inputRef={inputRef}
          expectedProductId={productId}
        />

        <div className="mt-4 rounded-xl border border-accent/15 bg-surface-2 px-4 py-3">{progress}</div>

        <button
          type="button"
          disabled={completing}
          onClick={requestDone}
          className="mt-3 w-full rounded-xl border border-accent/30 bg-surface-2 px-4 py-3 text-[0.88rem] font-bold text-accent-strong transition-colors hover:bg-accent/10 disabled:opacity-60"
        >
          {completing ? 'Working…' : doneLabel}
        </button>

        <p aria-live="polite" className="mt-3 min-h-[1.25rem] text-[0.82rem] text-text-faint">
          {busy ? 'Working…' : codes.length === 0 ? 'Waiting for a scan…' : 'Keep scanning, or press ' + doneLabel + '.'}
        </p>

        {/*
          One shared camera instance, opened either by the primary button or
          the flip icon in the field above - two <CameraScanner>s would fight
          each other for the one physical camera.
        */}
        <CameraScanner
          open={cameraOpen}
          onOpenChange={setCameraOpen}
          hideTrigger
          continuous
          statusSlot={progress}
          onScan={(code) => void handleCode(code)}
        />
      </div>

      {notice && (
        <NoticeDialog
          title={notice.title}
          body={notice.body}
          /*
            "Got it, next" rather than "Got it": the operator is mid-stack
            with more labels in hand, and the button should say what happens
            after they press it - carry on scanning - not just acknowledge.
          */
          confirmLabel="Got it, next"
          onConfirm={() => {
            setNotice(null);
            setTyped('');
            inputRef.current?.focus();
          }}
        />
      )}

      {shortfall !== null && (
        <NoticeDialog
          title={shortfallTitle}
          body={shortfallBody(shortfall, Math.max(0, expected - shortfall))}
          confirmLabel={shortfallConfirmLabel(shortfall)}
          cancelLabel="Keep scanning"
          onConfirm={() => {
            setShortfall(null);
            void onComplete(shortfall);
          }}
          onCancel={() => {
            setShortfall(null);
            inputRef.current?.focus();
          }}
        />
      )}
    </div>
  );

  // Portalled for the same reason scan-movement's own panels are: callers
  // sit inside table cells and forms, where a fixed overlay can end up
  // clipped by an ancestor's overflow.
  return typeof document === 'undefined' ? null : createPortal(panel, document.body);
}
