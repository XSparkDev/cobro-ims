'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CameraScanner } from '@/components/scanner/camera-scanner';
import { checkCodeAction, lookupBarcodeAction, releaseQrCodeAction } from '@/app/dashboard/scan/actions';
import { recordMovementAction } from '@/app/dashboard/actions';
import { HIDDEN_COST } from '@/lib/ui/cost-display';
import { beep } from '@/lib/ui/beep';
import { showSuccessToast } from '@/components/success-toast';
import { useIsMobile } from '@/lib/ui/use-is-mobile';
import { useCameraAvailable } from '@/lib/ui/use-camera-available';
import {
  scanAutostartEnabled,
  scanAutostartServerSnapshot,
  setScanAutostart,
  subscribeScanAutostart,
} from '@/lib/ui/scan-autostart';

interface Identified {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  unitOfMeasure: string;
  unitPrice: number | null;
  costsVisible: boolean;
}

/**
 * Deliberate pause after every accepted scan.
 *
 * Two jobs. It absorbs a scanner double-firing one physical trigger, which
 * would otherwise silently count an item twice - the failure that matters
 * most here, because nothing on screen would look wrong afterwards. And it
 * gives the operator a beat to see the tick and the new count before the
 * next item is read, so counting stays something they can follow rather than
 * a number that blurs upward.
 */
const SCAN_COOLDOWN_MS = 1500;

/** How long the code-number field's border stays green after a confirmed match, before the field clears for the next entry. */
const CONFIRM_FLASH_MS = 450;

/** How long the "wrong item" toast stays up. */
const TOAST_MS = 3000;

/**
 * The Overview's single action: Scan. It replaces the old submit button -
 * the scan IS the posting.
 *
 * Two steps, and the dialog stays open across both until the operator closes
 * it themselves:
 *
 *   1. SCAN  - read a code (USB scanner, camera, or typed). This only
 *              identifies the product against the catalogue; nothing is
 *              written yet, so a mis-scan costs nothing.
 *   2. COUNT - the product is pinned, and every further scan of that same
 *              code adds one to the quantity. Quantity is not typeable:
 *              the count comes from scanning, which is the whole point of
 *              standing at the bench with a scanner. Over-scanned by one?
 *              "Remove 1" walks it back.
 *
 * Nothing here closes the dialog. Posting returns to step 1 with the product
 * cleared, ready for the next item, because a store receiving a delivery is
 * working through a stack - reopening the dialog per item is the thing that
 * makes a scanner slower than a clipboard.
 *
 * Quantity and unit cost are lifted to the parent form rather than held
 * here, so the values in the dialog and the values shown in the form are
 * always the same ones - the form can't display something different from
 * what gets posted.
 *
 * The overlay is portalled onto document.body: this is mounted inside the
 * form's grid, and rendering a dialog inline puts interactive controls
 * inside that form where an Enter keypress can submit it.
 *
 * Two things gate it opening at all:
 *
 *   - `hasQrCodes`. Scanning resolves a code against either a product's
 *     legacy barcode or a generated per-unit QR code (lookupBarcodeAction),
 *     so with neither in the catalogue there is nothing any scan could ever
 *     match. Rather than open a scanner that can only fail, the button
 *     becomes a link to go and make them - see the "No QR codes yet" banner
 *     in the parent form for the fuller explanation.
 *   - `autoOpen` plus the operator's stored preference, below.
 */
export function ScanMovement({
  warehouseId,
  movementType,
  quantity,
  unitCost,
  canEditUnitCost,
  hasQrCodes,
  autoOpen = false,
  onQuantityChange,
  onUnitCostChange,
  onProductIdentified,
  onPosted,
  onQrCountDelta,
}: {
  warehouseId: string;
  movementType: string;
  quantity: string;
  unitCost: string;
  /**
   * `manage_pricing` - Admin only, the same permission PriceCell gates the
   * catalogue's price editor behind. Presentation only: postScanAction
   * re-checks this itself, so it decides what renders here, not what the
   * server accepts.
   *
   *   - Desktop, admin: editable (unchanged).
   *   - Desktop, non-admin: read-only, if costs are visible to them at all
   *     (product.costsVisible - a separate, broader setting); still the
   *     existing "Hidden by your administrator" placeholder otherwise.
   *   - Mobile, admin: editable, same as desktop.
   *   - Mobile, non-admin: not rendered at all - see the field below.
   */
  canEditUnitCost: boolean;
  /** False when nothing in the catalogue is scannable yet - no legacy barcodes AND no generated QR codes anywhere. */
  hasQrCodes: boolean;
  /**
   * Whether this instance may open itself on mount (subject to the operator's
   * stored preference). Passed explicitly rather than assumed, because the
   * preference is worded - and stored - as "on Overview": a second ScanMovement
   * mounted on some other page must not silently inherit that.
   */
  autoOpen?: boolean;
  onQuantityChange: (value: string) => void;
  onUnitCostChange: (value: string) => void;
  onProductIdentified: (productId: string) => void;
  onPosted: (message: string) => void;
  /**
   * Fired whenever a scan or a correction changes how many of THIS
   * product's generated codes are still available: -1 the instant a scan
   * consumes one (identify or countScan resolving with a real `qrCodeId`),
   * +1 when Remove 1 releases one back. Optional because the standalone
   * scan station and any future embedding don't all show an available-QR
   * count and have nothing to update.
   */
  onQrCountDelta?: (productId: string, delta: number) => void;
}) {
  /*
    Whether the dialog is up is DERIVED, not stored, and that is what makes
    "opens by itself, but stays closed once you've closed it" work without an
    effect that opens it on mount.

    `openOverride` is null until the operator has had their own say: no click,
    no close, so their standing preference decides. The moment they open or
    close it themselves, that choice takes over for the rest of the visit.
    Navigating back to Overview remounts this and returns to null, so the
    preference gets to decide again - which is the point of it.
  */
  const isMobile = useIsMobile();
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const autostart = useSyncExternalStore(
    subscribeScanAutostart,
    scanAutostartEnabled,
    scanAutostartServerSnapshot
  );
  /*
    Desktop only. On mobile there is no dialog to be open or closed - the
    panel is part of the page - so `open` is forced false there to keep the
    modal-only concerns (Escape-to-close, locking body scroll) from firing
    against a panel that nothing is covering.
  */
  const open = !isMobile && (openOverride ?? (autoOpen && hasQrCodes && autostart));
  /*
    Mobile's own version of the same derived state, kept deliberately
    separate from `open` above rather than just dropping the `!isMobile`
    guard: `open` also drives the desktop dialog's Escape-to-close and
    body-scroll-lock effects (both keyed on `open` below), and mobile's
    step-1 panel is inline PAGE CONTENT, not an overlay - locking body
    scroll while it's simply sitting in the page would trap the operator
    above the Inventory manager table they need to scroll past it to reach.
    Same formula, same shared `openOverride`, different consequences.
  */
  const mobileOpen = isMobile && (openOverride ?? (autoOpen && hasQrCodes && autostart));

  const [step, setStep] = useState<'scan' | 'count'>('scan');
  const [product, setProduct] = useState<Identified | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batchRef, setBatchRef] = useState('');
  /** Last successful post, kept on screen so the operator sees it after the dialog resets. */
  const [lastPosted, setLastPosted] = useState<string | null>(null);

  // The one shared camera instance's open state. Lifted here (rather than
  // left inside CameraScanner) because TWO places need to be able to open it:
  // the primary code-entry button, and the small inline "switch to camera"
  // icon next to the text field - see ScanCodeRow below. Both drive this same
  // flag instead of each owning a separate camera/MediaStream.
  const [cameraOpen, setCameraOpen] = useState(false);

  // Controlled text for the two code-entry fields (one per step). Controlled
  // rather than left to the DOM: the border colour (idle/red/green) depends
  // on whether there is text and whether it has been confirmed, which needs
  // to be read on every keystroke.
  const [scanTyped, setScanTyped] = useState('');
  const [scanConfirmed, setScanConfirmed] = useState(false);
  const [countTyped, setCountTyped] = useState('');
  const [countConfirmed, setCountConfirmed] = useState(false);
  /*
    Red is reserved for "this exact code was submitted and refused", which is
    why these are separate from the `confirmed` flags rather than derived
    from "has text but isn't confirmed". They are cleared the moment the
    operator edits the field again - a rejection is about the code that was
    tried, not about the box it was typed into.
  */
  const [scanRejected, setScanRejected] = useState(false);
  const [countRejected, setCountRejected] = useState(false);

  /*
    How many of this product's codes were available when counting began -
    the "10" in "3 of 10". Captured ONCE, at identify time, and never
    recomputed: the pool shrinks as this very count consumes from it, so
    re-reading it mid-count would make the target chase the progress and
    always read "n of n".

    Null for a legacy shared barcode, which has no pool of individual codes
    to count against - there is no honest total to show, so no progress is
    shown either.
  */
  const [expectedTotal, setExpectedTotal] = useState<number | null>(null);

  /*
    The "already scanned" modal (item 3). A toast alone was missed mid-scan
    and the red styling made a harmless double-read look like a fault; a
    small dialog stops the hand, says the one thing that matters, and goes
    away on a tap.
  */
  const [duplicateNotice, setDuplicateNotice] = useState<string | null>(null);

  /** Set when posting is short of the expected count - drives the confirm dialog (item 5). */
  const [shortfallConfirm, setShortfallConfirm] = useState<{ scanned: number; expected: number } | null>(null);

  function changeAutostart(enabled: boolean) {
    setScanAutostart(enabled);
    /*
      Pin the dialog open for the rest of this visit. Without this, unticking
      the box would drop `autostart` to false while `openOverride` was still
      null - and the dialog the operator is standing in would vanish
      mid-sentence as the derived value flipped. "Don't do this again" is not
      "close this now".
    */
    setOpenOverride(true);
  }

  /*
    One entry per accepted scan, not just a running total. This is what lets
    "Remove 1" offer a choice when there is more than one to choose from -
    without it there is nothing to show a picker over, just a number. The
    array is the source of truth for the count; `quantity` (the parent
    form's field) is kept in step with it on every change via
    onQuantityChange, so the posted quantity can never drift from what these
    entries actually add up to.
  */
  /**
   * `qrCodeId` is set only when this specific scan consumed a per-unit
   * ProductQrCode row (null for the legacy shared `product.barcode`, which
   * isn't a generated row and has nothing to release). `code` is kept
   * alongside it because releasing back to 'available' is done by code
   * value, not id - see removeScanEvent below.
   */
  const [scanEvents, setScanEvents] = useState<{ id: number; at: string; code: string; qrCodeId: string | null }[]>([]);
  const nextEventIdRef = useRef(1);

  function resetScanEventsTo(count: 0, replacement?: never): void;
  function resetScanEventsTo(count: 1, replacement: { code: string; qrCodeId: string | null }): void;
  function resetScanEventsTo(count: 0 | 1, replacement?: { code: string; qrCodeId: string | null }) {
    if (count === 0) {
      setScanEvents([]);
      return;
    }
    const id = nextEventIdRef.current++;
    setScanEvents([{ id, at: new Date().toLocaleTimeString('en-ZA', { hour12: false }), ...replacement! }]);
    onQuantityChange('1');
  }

  function addScanEvent(entry: { code: string; qrCodeId: string | null }) {
    const id = nextEventIdRef.current++;
    setScanEvents((prev) => {
      const next = [...prev, { id, at: new Date().toLocaleTimeString('en-ZA', { hour12: false }), ...entry }];
      onQuantityChange(String(next.length));
      return next;
    });
  }

  /**
   * Omit `id` to remove the most recent scan - what a bare "Remove 1" click
   * does when there is only one to remove.
   *
   * If the scan being dropped had consumed a per-unit code, that code is
   * released back to 'available' (fire-and-forget: nothing in the UI is
   * waiting on it, and a failed release just leaves one code short of
   * pristine bookkeeping rather than blocking the correction the operator
   * is actively trying to make).
   */
  function removeScanEvent(id?: number) {
    setScanEvents((prev) => {
      if (prev.length === 0) return prev;
      const removed = id === undefined ? prev[prev.length - 1] : prev.find((e) => e.id === id);
      const next = id === undefined ? prev.slice(0, -1) : prev.filter((e) => e.id !== id);
      if (removed?.qrCodeId) {
        void releaseQrCodeAction(removed.code);
        if (product) onQrCountDelta?.(product.id, 1);
      }
      onQuantityChange(String(next.length));
      return next;
    });
  }

  const scanRef = useRef<HTMLInputElement>(null);
  const countScanRef = useRef<HTMLInputElement>(null);

  /*
    Cooldown is held in BOTH a ref and state on purpose. The ref is what the
    scan handler tests against: a scanner firing twice in the same tick would
    read a stale value from state, which is precisely the double-count this
    exists to stop. The state copy only drives the countdown display.
  */
  const cooldownUntilRef = useRef(0);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);

  // The "wrong item while counting" toast. Keyed so a second mismatch while
  // the first toast is still up restarts its 3-second clock and its slide-in
  // animation, rather than being swallowed by the first timer.
  const [toast, setToast] = useState<{ key: number; message: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastCounterRef = useRef(0);

  function showToast(message: string) {
    toastCounterRef.current += 1;
    setToast({ key: toastCounterRef.current, message });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (cooldownUntil === 0) return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= cooldownUntil) clearInterval(id);
    }, 100);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  const cooling = cooldownUntil > now;
  const secondsLeft = cooling ? Math.max(1, Math.ceil((cooldownUntil - now) / 1000)) : 0;

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenOverride(false);
    }
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  // Focus follows the step, after that step's DOM has committed. Both steps
  // put focus on a code field, because in both a USB scanner is the
  // expected next input.
  useEffect(() => {
    if (!open && !isMobile) return;
    if (step === 'scan') scanRef.current?.focus();
    else countScanRef.current?.focus();
  }, [open, step, isMobile]);

  function startCooldown() {
    const until = Date.now() + SCAN_COOLDOWN_MS;
    cooldownUntilRef.current = until;
    setCooldownUntil(until);
    setNow(Date.now());
  }

  /** Back to step 1 with nothing pinned. Does NOT close the dialog. */
  function backToScan() {
    setStep('scan');
    setProduct(null);
    setError(null);
    setBatchRef('');
    setScanTyped('');
    setScanConfirmed(false);
    setScanRejected(false);
    setCountTyped('');
    setCountConfirmed(false);
    setCountRejected(false);
    setExpectedTotal(null);
    setDuplicateNotice(null);
    setShortfallConfirm(null);
    resetScanEventsTo(0);
    cooldownUntilRef.current = 0;
    setCooldownUntil(0);
  }

  async function identify(raw: string) {
    const code = raw.replace(/[\r\n\t]/g, '').trim();
    if (!code) return;
    setBusy(true);
    setError(null);
    try {
      const res = await lookupBarcodeAction(code);
      if (res.ok && res.product) {
        setProduct({
          id: res.product.id,
          sku: res.product.sku,
          name: res.product.name,
          barcode: res.product.barcode,
          unitOfMeasure: res.product.unitOfMeasure,
          unitPrice: res.product.unitPrice,
          costsVisible: res.product.costsVisible,
        });
        // Mirror it into the form so the Product field shows what was scanned.
        onProductIdentified(res.product.id);
        // The scan that identified the item is itself the first one counted -
        // starting at 0 would make the operator scan the same item twice to
        // record one of it.
        resetScanEventsTo(1, { code: res.barcode, qrCodeId: res.qrCodeId });
        if (res.qrCodeId) onQrCountDelta?.(res.product.id, -1);
        // +1 for the code this very scan just consumed, so the total is the
        // pool as it stood before counting started.
        setExpectedTotal(res.qrCodeId ? res.availableQrCount + 1 : null);
        // Prefill from the product's own price rather than leaving whatever
        // a previous scan left behind - a stale cost from the last item is
        // worse than a fresh one the operator has to type. Still just a
        // starting point: the field stays editable for a delivery that
        // negotiated a different price this time.
        onUnitCostChange(
          res.product.costsVisible && res.product.unitPrice !== null
            ? String(res.product.unitPrice)
            : '0'
        );
        setLastPosted(null);
        beep(true);
        startCooldown();
        // Green flash before the screen changes, so the confirmation is
        // actually seen rather than replaced by the next screen instantly.
        setScanConfirmed(true);
        setError(null);
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_FLASH_MS));
        setStep('count');
      } else {
        beep(false);
        setScanConfirmed(false);
        setScanRejected(true);
        setError(res.message);
        // Deliberately NOT clearing the field - the red border and the code
        // that was rejected stay on screen together, so the operator can see
        // exactly what was typed instead of it vanishing and the message
        // being the only trace anything happened.
        scanRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * A scan while counting: one more of the pinned item, or a rejection.
   *
   * `refocus` is false for camera scans. The camera overlay sits on top of
   * the dialog, so pulling focus back into the field underneath it does
   * nothing visible on a desktop and pops the on-screen keyboard up behind
   * the viewfinder on a phone - which is where this feature is actually used.
   *
   * Goes through the SAME server-side lookup as the first, identifying
   * scan (`expectedProductId` pinned to the product already on screen) -
   * not just a local string comparison against `product.barcode` - because
   * that's the only place a per-unit code actually gets marked 'used'.
   * Without it, counting would never consume anything: the legacy shared
   * barcode always matches string-for-string on repeat, but a generated
   * per-unit code has to be individually resolved and flipped each time,
   * which only the server can do.
   */
  async function countScan(raw: string, refocus = true) {
    const code = raw.replace(/[\r\n\t]/g, '').trim();
    if (!code || !product) {
      if (refocus) countScanRef.current?.focus();
      return;
    }

    if (Date.now() < cooldownUntilRef.current) {
      // Inside the pause. Silent by design: this is overwhelmingly a scanner
      // double-fire rather than a person, and an error for it would cry wolf.
      if (refocus) {
        setCountTyped('');
        countScanRef.current?.focus();
      }
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await lookupBarcodeAction(code, product.id);

      if (res.ok && res.product && res.product.id === product.id) {
        setError(null);
        setCountConfirmed(true);
        setCountRejected(false);
        addScanEvent({ code: res.barcode, qrCodeId: res.qrCodeId });
        if (res.qrCodeId) onQrCountDelta?.(product.id, -1);
        beep(true);
        startCooldown();
        // Same green-flash-then-clear beat as the identify step, so a repeat
        // scan reads the same way the first one did.
        setTimeout(() => {
          setCountTyped('');
          setCountConfirmed(false);
          if (refocus) countScanRef.current?.focus();
        }, CONFIRM_FLASH_MS);
        return;
      }

      beep(false);
      setCountConfirmed(false);
      setCountRejected(true);
      if (res.alreadyUsed) {
        /*
          A real code for this product, already counted. Deliberately NOT
          routed through setError/showToast with the rest: those are styled
          for problems, and this isn't one - the count just doesn't move.
          It gets its own calm modal instead, and `countRejected` is left
          false so the field doesn't turn red either.
        */
        setCountRejected(false);
        setError(null);
        setDuplicateNotice('This code has already been counted, so nothing was added.');
      } else if (res.wrongProduct || res.notFound || !res.ok) {
        /*
          A different code is refused rather than silently switching the
          pinned product. Switching would fold two items into one count with
          no visible sign - the operator would post a quantity of the wrong
          thing. Refusing costs them one scan; switching costs a wrong stock
          movement. Same message regardless of which of the three this was -
          the operator's next action is identical either way: scan the
          pinned item, or press ✕ to start over.
        */
        setError(
          `That's a different item, not ${product.sku}. Scan ${product.sku} to keep counting it, or press ✕ to start a new count.`
        );
        showToast(`Wrong item - please scan ${product.sku} instead.`);
      }
      if (refocus) countScanRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  /** Bare "Remove 1": drops the most recent scan. Used when there's only one to choose from. */
  function removeLastScan() {
    removeScanEvent();
    setError(null);
  }

  /** From the picker: drop one specific scan, chosen by the operator rather than always "the last one". */
  function removeSpecificScan(id: number) {
    removeScanEvent(id);
    setError(null);
  }

  /**
   * The single camera's scan handler. Routes on the CURRENT step, which is
   * safe because CameraScanner holds `onScan` in a ref it refreshes every
   * render - the decode loop always calls this closure, never a stale one.
   */
  function handleCameraScan(value: string) {
    if (step === 'scan') void identify(value);
    else void countScan(value, false);
  }

  /**
   * Posts the count.
   *
   * `force` skips the shortfall check. The check itself (item 5) exists
   * because the whole point of counting against a known pool is to notice
   * what ISN'T there: if 10 codes were available and only 8 got scanned,
   * two units are unaccounted for, and posting silently would bury exactly
   * the fact the count was taken to surface. So the first press asks; the
   * confirm dialog's own button calls back with force.
   */
  async function post(force = false) {
    if (!product) return;
    if (!quantity || Number(quantity) <= 0) {
      setError('Nothing counted yet - scan the item to add one.');
      countScanRef.current?.focus();
      return;
    }

    const scanned = scanEvents.length;
    if (!force && expectedTotal !== null && scanned < expectedTotal) {
      setShortfallConfirm({ scanned, expected: expectedTotal });
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set('productId', product.id);
      fd.set('warehouseId', warehouseId);
      fd.set('movementType', movementType);
      fd.set('quantity', quantity);
      // The action requires a cost; a blank box is a real zero, not a guess.
      fd.set('unitCost', unitCost === '' ? '0' : unitCost);
      fd.set('batchRef', batchRef);

      const res = await recordMovementAction({ error: null, success: null }, fd);
      if (res.error) {
        setError(res.error);
        return;
      }
      setShortfallConfirm(null);
      const message = `${res.success ?? 'Posted.'} (${Number(quantity).toLocaleString()} ${product.unitOfMeasure} of ${product.sku})`;
      onPosted(message);
      setLastPosted(message);
      /*
        The shared light-green toast - the same "that worked" treatment
        reserving, requesting and releasing use. Short, unlike `lastPosted`
        (the full sentence with the new on-hand and WAC, kept in the panel):
        the toast is a glance, the panel line is the record.
      */
      showSuccessToast(`${Number(quantity).toLocaleString()} ${product.unitOfMeasure} recorded successfully.`);
      // Straight back to scanning the next item. The dialog stays open.
      backToScan();
    } finally {
      setBusy(false);
    }
  }

  /*
    What the operator sees INSIDE the camera overlay. The overlay covers the
    dialog completely, so the running count, the success tick and the
    over-scan correction have to be drawn here - rendering them only in the
    dialog underneath would mean that during camera scanning, which is the
    whole point of this screen, none of them are visible.
  */
  const cameraStatus = (
    <div className="flex flex-col gap-2">
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-[0.78rem] leading-snug text-danger-text"
        >
          {error}
        </p>
      )}

      {step === 'count' && product ? (
        <div className="rounded-xl border border-accent/15 bg-surface-2 px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              {/* Product name: minty green and prominent, per the request that it be unmistakable in this compact panel. */}
              <div className="truncate text-[0.92rem] font-bold leading-snug text-[#3ddc97]">
                {product.name}
              </div>
              <div className="truncate font-mono-brand text-[0.68rem] text-text-faint">{product.sku}</div>
              <div
                aria-live="polite"
                aria-label={`Scanned quantity: ${Number(quantity) || 0} ${product.unitOfMeasure}`}
                className="mt-0.5 font-display text-[1.7rem] font-bold leading-tight tabular-nums text-text"
              >
                {Number(quantity) || 0}
                <span className="ml-1 text-[0.78rem] font-semibold text-text-muted">
                  {product.unitOfMeasure}
                </span>
              </div>
            </div>
            <RemoveOneControl
              events={scanEvents}
              onRemoveLast={removeLastScan}
              onRemoveSpecific={removeSpecificScan}
              disabled={(Number(quantity) || 0) <= 0}
            />
          </div>
          <div
            aria-live="polite"
            className="mt-1.5 flex items-center gap-1.5 border-t border-accent/20 pt-1.5"
          >
            {cooling ? (
              <>
                <span className="text-accent-strong">
                  <CheckIcon />
                </span>
                <span className="text-[0.76rem] font-semibold text-accent-strong">Counted</span>
                <span className="text-[0.76rem] text-text-faint">· ready in {secondsLeft}s</span>
              </>
            ) : (
              <span className="text-[0.95rem] font-bold text-[#FE5000]">Ready - scan to add 1.</span>
            )}
          </div>
          {expectedTotal !== null && (
            <div className="mt-1.5 border-t border-accent/20 pt-1.5">
              <ScanProgress scanned={scanEvents.length} expected={expectedTotal} unit={product.unitOfMeasure} />
            </div>
          )}
        </div>
      ) : (
        <>
          {lastPosted && (
            <p
              role="status"
              className="flex items-start gap-2 rounded-lg border border-accent/40 bg-accent/[0.12] px-3 py-2 text-[0.78rem] leading-snug text-text"
            >
              <span className="mt-0.5 flex-none text-accent-strong">
                <CheckIcon />
              </span>
              <span>{lastPosted}</span>
            </p>
          )}
          <p className="rounded-lg border border-accent/[0.14] bg-surface-2 px-3 py-2 text-[0.78rem] text-text-muted">
            Scan an item to start counting it.
          </p>
        </>
      )}
    </div>
  );

  /*
    The scan/count body, with no opinion about what frames it. Three things
    render it, and they are genuinely different containers rather than one
    container styled three ways:

      - desktop: a modal dialog over the page (below);
      - mobile, step 1: inline in the Overview page, no overlay at all;
      - mobile, step 2: a full-screen page of its own.

    `dismiss` is what the ✕ does, and it differs per frame - close the
    dialog, or go back a step - so the frame supplies it. Null means no ✕
    at all, which is the inline case: there is nothing to close when the
    panel simply is part of the page.
  */
  const panelBody = (
    <>

        {step === 'scan' && (
          <>
            {lastPosted && (
              <p
                role="status"
                className="mb-3 flex items-start gap-2 rounded-xl border border-accent/40 bg-accent/[0.12] px-3 py-2.5 text-[0.82rem] text-text"
              >
                <span className="mt-0.5 flex-none text-accent-strong">
                  <CheckIcon />
                </span>
                <span>{lastPosted}</span>
              </p>
            )}
            <p className="mb-3 text-[0.83rem] text-text-muted">
              Scan an item to start counting it. Nothing is posted yet.
            </p>

            {/* The scan input is the first, most prominent thing on this screen. */}
            <ScanCodeRow
              inputRef={scanRef}
              value={scanTyped}
              onChange={(next) => {
                setScanTyped(next);
                setScanRejected(false);
              }}
              confirmed={scanConfirmed}
              rejected={scanRejected}
              disabled={busy}
              placeholder="Type or scan the code number"
              onSubmitCode={(code) => void identify(code)}
              onOpenCamera={() => setCameraOpen(true)}
            />

            {/*
              The opt-out for the auto-open, put where the thing it controls
              actually happened: this is the screen that appeared by itself,
              so this is where someone who didn't want it will look to stop
              it. Only on step 1 - during a count it would be noise beside
              the quantity, and the dialog is already long there.

              Fixed during the mobile-repair audit: this used to be hidden
              on mobile entirely, on the reasoning that mobile's panel was
              always inline with nothing to auto-open OR stay shut - true
              when that was written, but mobile now has the exact same
              collapsed-pill / expanded-panel split desktop does (see
              `mobileOpen` above), so the preference controls something real
              on both, and hiding the one control that explains "why did
              this open by itself" on mobile left no way to turn it off there.
            */}
            <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-accent/[0.14] bg-surface-2 px-3 py-2.5">
              <input
                type="checkbox"
                checked={autostart}
                onChange={(e) => changeAutostart(e.target.checked)}
                className="mt-0.5 h-4 w-4 flex-none accent-accent"
              />
              <span className="text-[0.78rem] leading-snug text-text-muted">
                Open this automatically on Overview
                <span className="block text-text-faint">
                  Untick and it stays shut until you press Scan.
                </span>
              </span>
            </label>
          </>
        )}

        {step === 'count' && product && (
          <>
            {/*
              "Scan the next one" moved to the top of the Counting screen -
              the same reasoning as step 1: scanning is the primary action
              here, so it is the first thing the operator sees and reaches
              for, not something found after the quantity display.
            */}
            <div className="mb-3">
              <ScanCodeRow
                inputRef={countScanRef}
                value={countTyped}
                onChange={(next) => {
                  setCountTyped(next);
                  setCountRejected(false);
                }}
                confirmed={countConfirmed}
                rejected={countRejected}
                expectedProductId={product.id}
                disabled={busy}
                placeholder={cooling ? `Ready in ${secondsLeft}s…` : 'Scan the next one'}
                onSubmitCode={(code) => void countScan(code)}
                onOpenCamera={() => setCameraOpen(true)}
              />
              <div
                aria-live="polite"
                className="mt-1.5 flex items-center gap-1.5"
              >
                {cooling ? (
                  <>
                    <span className="text-accent-strong">
                      <CheckIcon />
                    </span>
                    <span className="text-[0.78rem] font-semibold text-accent-strong">Counted</span>
                    <span className="text-[0.78rem] text-text-faint">· ready in {secondsLeft}s</span>
                  </>
                ) : (
                  <span className="text-[0.95rem] font-bold text-[#FE5000]">Ready - scan to add 1.</span>
                )}
              </div>
              {expectedTotal !== null && (
                <div className="mt-2.5">
                  <ScanProgress scanned={scanEvents.length} expected={expectedTotal} unit={product.unitOfMeasure} />
                </div>
              )}
            </div>

            {/*
              The identity block: what was scanned, and the standing facts
              about it. Unit and price are read-only here on purpose - they
              belong to the product, not this movement, and price is
              admin-set on the catalogue.
            */}
            <div className="mb-3 overflow-hidden rounded-xl border border-accent/15 bg-surface-2">
              <div className="px-4 pt-3 pb-2.5">
                <div className="text-[0.68rem] font-semibold uppercase tracking-wide text-text-faint">
                  Counting
                </div>
                {/* Product name: minty green and clearly visible, as requested. */}
                <div className="mt-1 text-[0.95rem] font-bold leading-snug text-[#3ddc97]">
                  {product.name}
                </div>
                <div className="font-mono-brand text-[0.72rem] text-text-faint">{product.sku}</div>
              </div>
              <dl className="grid grid-cols-2 gap-px border-t border-accent/10 bg-accent/10">
                <div className="bg-surface-2 px-4 py-2">
                  <dt className="text-[0.66rem] font-semibold uppercase tracking-wide text-text-faint">
                    Unit
                  </dt>
                  <dd className="mt-0.5 text-[0.82rem] text-text-muted">{product.unitOfMeasure}</dd>
                </div>
                <div className="bg-surface-2 px-4 py-2">
                  <dt className="text-[0.66rem] font-semibold uppercase tracking-wide text-text-faint">
                    Price
                  </dt>
                  <dd className="mt-0.5 text-[0.82rem] tabular-nums text-text-muted">
                    {!product.costsVisible ? (
                      <span className="text-text-faint" title="Hidden by your administrator">
                        {HIDDEN_COST}
                      </span>
                    ) : product.unitPrice === null ? (
                      <span className="text-text-faint">Not priced</span>
                    ) : (
                      `R ${product.unitPrice.toFixed(2)}`
                    )}
                  </dd>
                </div>
              </dl>
            </div>

            {/*
              The count. Read-only on purpose: it is what the scanner has
              actually read, and a typeable box beside a scanner invites the
              two to disagree with no way to tell which is right. "Remove 1"
              is the single correction, which is all an over-scan needs.
            */}
            <div className="rounded-xl border border-accent/15 bg-surface-2 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[0.7rem] font-semibold uppercase tracking-wide text-text-faint">
                    Scanned quantity ({product.unitOfMeasure})
                  </div>
                  <div
                    aria-live="polite"
                    aria-label={`Scanned quantity: ${quantity} ${product.unitOfMeasure}`}
                    className="font-display text-[2.1rem] font-bold leading-tight tabular-nums text-text"
                  >
                    {Number(quantity) || 0}
                  </div>
                </div>
                <RemoveOneControl
                  events={scanEvents}
                  onRemoveLast={removeLastScan}
                  onRemoveSpecific={removeSpecificScan}
                  disabled={busy || (Number(quantity) || 0) <= 0}
                  size="large"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-col gap-3">
              {/*
                Unit cost is Admin-only to EDIT (`manage_pricing`), which is
                a narrower gate than `product.costsVisible` (whether this
                user may see money at all - a separate, broader setting an
                admin can turn on for every role). Three cases, checked in
                this order:

                  1. Mobile, non-admin: not rendered at all, editable or
                     not - the phone screen should not carry a price field a
                     non-admin can't use. No label, no placeholder, no gap.
                  2. Costs hidden from this user entirely (desktop only by
                     this point - mobile non-admin already returned above,
                     and an admin always has costsVisible=true): the
                     existing "Hidden by your administrator" placeholder,
                     unchanged.
                  3. Costs visible: editable for admin (unchanged input),
                     read-only for anyone else (desktop only, again - see
                     case 1).

                recordMovementAction (this component posts through it, see
                `post()` below) re-checks manage_pricing itself before
                trusting a submitted unit cost, so this is presentation, not
                the security boundary - a forged request still gets refused
                and falls back to the location's existing weighted-average
                cost server-side.
              */}
              {isMobile && !canEditUnitCost ? null : !product.costsVisible ? (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.8rem] font-semibold text-text-muted">Unit cost (R)</span>
                  {/*
                    Not merely disabled: when costs are withheld the server
                    never sent a figure, so there is nothing to show and
                    nothing to submit. The movement still posts - the action
                    falls back to the location's weighted-average cost.
                  */}
                  <div
                    title="Hidden by your administrator"
                    className="rounded-xl border border-accent/[0.14] bg-surface-3 px-4 py-3.5 text-[1.05rem] text-text-faint"
                  >
                    {HIDDEN_COST}
                  </div>
                </label>
              ) : canEditUnitCost ? (
                /*
                  A plain, right-aligned number field - no +/- steppers. Unit
                  cost is usually just confirmed as-is (it's prefilled from
                  the product's price) or corrected once by typing a
                  negotiated figure, not nudged up from zero the way a count
                  is, so the steppers were an extra control with nothing to
                  usefully add here.
                */
                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.8rem] font-semibold text-text-muted">Unit cost (R)</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    aria-label="Unit cost in Rand"
                    min={0}
                    step={0.01}
                    value={unitCost}
                    disabled={busy}
                    onChange={(e) => onUnitCostChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      void post();
                    }}
                    className="w-full rounded-xl border border-accent/15 bg-surface-2 px-4 py-3 text-right text-[1.15rem] font-semibold tabular-nums text-text outline-none transition-colors focus:border-accent focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
              ) : (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[0.8rem] font-semibold text-text-muted">Unit cost (R)</span>
                  {/*
                    Desktop, non-admin, costs visible: read the figure, can't
                    change it. Not a disabled <input> - see the identical
                    choice (and why) on record-movement-form.tsx's own Unit
                    cost field.
                  */}
                  <div
                    title="Only an administrator can change unit cost"
                    className="rounded-xl border border-accent/[0.14] bg-surface-3 px-4 py-3.5 text-right text-[1.05rem] font-semibold tabular-nums text-text-faint"
                  >
                    R {(Number(unitCost) || 0).toFixed(2)}
                  </div>
                </label>
              )}

              {/*
                Live total - the number the operator is actually here to
                check before committing. Bold and set apart in its own
                highlighted row rather than folded into the field list, since
                it's the answer, not another input.
              */}
              <div className="flex items-center justify-between rounded-xl border border-accent/15 bg-surface-2 px-4 py-3">
                <span className="text-[0.78rem] font-semibold uppercase tracking-wide text-text-muted">
                  Total
                </span>
                <span className="font-display text-[1.3rem] font-bold tabular-nums text-accent-strong">
                  {product.costsVisible
                    ? `R ${(
                        (Number(quantity) || 0) * (Number(unitCost) || 0)
                      ).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : HIDDEN_COST}
                </span>
              </div>
            </div>

            {/*
              Batch is per-movement, unlike unit and price above: it records
              which consignment THIS stock arrived on. It sits below the
              total - it's optional context for the record, not part of
              deciding whether the total is right.
            */}
            <label className="mt-3 flex flex-col gap-1.5">
              <span className="text-[0.75rem] font-semibold text-text-muted">
                Batch / delivery note <span className="font-normal text-text-faint">(optional)</span>
              </span>
              <input
                type="text"
                value={batchRef}
                onChange={(e) => setBatchRef(e.target.value)}
                disabled={busy}
                placeholder="e.g. DEL-4471"
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  void post();
                }}
                className="rounded-xl border border-accent/[0.14] bg-surface-2 px-4 py-3 font-mono-brand text-[0.95rem] text-text placeholder:font-body placeholder:text-[0.85rem] placeholder:text-text-faint focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/[0.18] disabled:opacity-60"
              />
            </label>

            <button
              type="button"
              onClick={() => void post()}
              disabled={busy}
              className="mt-4 w-full rounded-lg bg-accent px-4 py-3 text-[0.92rem] font-bold text-ink shadow-[0_1px_0_0_rgba(0,0,0,0.15)] transition-colors hover:bg-accent-hover disabled:opacity-60"
            >
              {busy
                ? 'Posting…'
                : `Post movement (${Number(quantity) || 0} ${product.unitOfMeasure})`}
            </button>
          </>
        )}

        {/*
          ONE camera for the whole dialog, mounted outside both step blocks
          and controlled (open/onOpenChange) rather than owning its own
          trigger. It used to be rendered twice - once per step - which meant
          a successful identify flipped step 'scan' -> 'count', unmounted the
          first instance and mounted the second, tearing the camera stream
          down and closing the overlay after every single scan. Keeping a
          single instance here is what lets the camera stay open across
          identify, counting, posting and on to the next item; `continuous`
          then stops the decode loop from closing it on a hit. `hideTrigger`
          is set because ScanCodeRow supplies its own triggers (the primary
          button and the inline flip icon) that both open this same instance.
        */}
        <CameraScanner
          open={cameraOpen}
          onOpenChange={setCameraOpen}
          hideTrigger
          continuous
          statusSlot={cameraStatus}
          onScan={handleCameraScan}
        />

        <p aria-live="polite" className="mt-3 min-h-[1.25rem] text-[0.82rem]">
          {busy ? (
            <span className="text-text-muted">Working…</span>
          ) : error ? (
            <span className="text-danger-text">✕ {error}</span>
          ) : (
            <span className="text-text-faint">
              {step === 'scan'
                ? 'Waiting for a scan…'
                : product?.costsVisible && !(isMobile && !canEditUnitCost)
                  ? 'Keep scanning to count. Press Enter in Unit cost or Batch to post.'
                  : 'Keep scanning to count. Press Enter in Batch to post.'}
            </span>
          )}
        </p>
    </>
  );

  /*
    The "wrong item" toast - separate from the inline error inside the
    panel, deliberately. The inline error sits inside the card; this rides
    above everything, anchored to the top of the screen, so it reads as
    arriving rather than living there. It disappears on its own after a few
    seconds and needs no dismissal, which the inline error (still visible
    until the next scan) does not. Rendered alongside every frame below,
    since a mis-scan is just as possible inline as in the dialog.
  */
  const toastNode = toast ? <MismatchToast key={toast.key} message={toast.message} /> : null;

  /*
    Two small dialogs that ride above whichever frame the panel is in.
    Both are portalled with the frames rather than rendered inside the
    panel body, so they sit over the counting screen on a phone the same
    way they sit over the dialog on a desktop.
  */
  const noticeNodes = (
    <>
      {/* Item 3: a double-read is a non-event. Neutral, one line, one button. */}
      {duplicateNotice && (
        <NoticeDialog
          title="Already counted"
          body={duplicateNotice}
          // "Got it, next" rather than "Got it": the operator is mid-stack
          // with more labels in hand, so the button says what happens after
          // they press it - carry on scanning - not just "understood".
          confirmLabel="Got it, next"
          onConfirm={() => {
            setDuplicateNotice(null);
            countScanRef.current?.focus();
          }}
        />
      )}

      {/*
        Item 5: posting short of the expected pool. Phrased as the question
        it is - some units aren't accounted for, is that right? - with the
        numbers spelled out, because "post anyway" is a legitimate answer
        (stock genuinely goes missing) and so is "keep scanning".
      */}
      {shortfallConfirm && product && (
        <NoticeDialog
          title="Some units aren't accounted for"
          body={
            `Expecting ${shortfallConfirm.expected.toLocaleString()} ${product.unitOfMeasure} of ${product.sku}, ` +
            `but ${shortfallConfirm.scanned.toLocaleString()} ${shortfallConfirm.scanned === 1 ? 'was' : 'were'} scanned - ` +
            `${(shortfallConfirm.expected - shortfallConfirm.scanned).toLocaleString()} missing. ` +
            `Post the ${shortfallConfirm.scanned.toLocaleString()} you counted, or keep scanning to find the rest.`
          }
          confirmLabel={`Post ${shortfallConfirm.scanned.toLocaleString()} anyway`}
          cancelLabel="Keep scanning"
          onConfirm={() => void post(true)}
          onCancel={() => {
            setShortfallConfirm(null);
            countScanRef.current?.focus();
          }}
        />
      )}
    </>
  );

  const overlay = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Scan stock"
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
    >
      {/*
        No backdrop-click-to-close. A half-counted stack is easy to lose to a
        stray click beside the dialog, and re-counting it is the expensive
        kind of mistake. Escape and the ✕ are the two deliberate ways out.
      */}
      <div className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl border border-accent/[0.14] bg-surface p-5">
        <PanelHeader step={step} dismissLabel="Close scanner" onDismiss={() => setOpenOverride(false)} />
        {panelBody}
      </div>
      {toastNode}
      {noticeNodes}
    </div>
  );

  /*
    Mobile, step 2. A full-screen page rather than a dialog: it fills the
    viewport, sits on the app's own background instead of a dimmed backdrop,
    and its ✕ goes back to the scan screen rather than closing anything.
    Portalled for the same reason the dialog is - this component is mounted
    inside a <form>, and a stray Enter on a control rendered inline there
    would submit it.

    Deliberately NOT a separate route. Everything on this screen - the
    pinned product, the running count, the codes already consumed - lives in
    this component's state, and a real navigation would either throw that
    away or need the whole count serialised into the URL to survive. What
    the operator experiences is a different screen, which is what was asked
    for; what the code keeps is one uninterrupted count.
  */
  const mobileCountPage = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Counting"
      className="no-print fixed inset-0 z-50 overflow-y-auto bg-bg px-4 py-5"
    >
      <PanelHeader step={step} dismissLabel="Back to scanning" onDismiss={backToScan} />
      {panelBody}
      {toastNode}
      {noticeNodes}
    </div>
  );

  /*
    Nothing in the catalogue carries a QR code yet, so there is no code any
    scan could resolve. The action becomes "go and make them" - a real link,
    not a button that opens a scanner and then explains it cannot work.
    Same size and position as the Scan button it replaces, so the form's
    layout doesn't shift between the two states.
  */
  if (!hasQrCodes) {
    return (
      <a
        href="/dashboard/labels"
        className="mx-auto flex h-9 w-full max-w-[220px] items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-[0.85rem] font-bold text-ink transition-colors hover:bg-accent-hover"
      >
        <QrIcon />
        Create QR codes
      </a>
    );
  }

  /*
    Mobile. No modal overlay for step 1 - the phone IS the scanner, so a
    dialog that covers the stat tiles the moment the page loads is in the
    way rather than in hand. Step 1 sits inline in the page as ordinary
    content when open; step 2 always takes over the screen as its own page
    (see mobileCountPage), same as before.

    But it DOES now have the same collapsed/expanded split desktop has,
    via `mobileOpen`: collapsed shows the identical "Scan" trigger pill
    desktop uses (so Scan and Request QR sit together as one compact,
    centred pair on Overview - see record-movement-form.tsx, which renders
    this same trigger for both viewports rather than two different ones).
    Auto-open, the checkbox, and a manual tap all still work exactly as
    before - only the resting state changed, from "always expanded" to
    "collapsed until opened", matching how desktop already behaved.
  */
  if (isMobile) {
    if (!mobileOpen) {
      return (
        <button
          type="button"
          onClick={() => {
            backToScan();
            setLastPosted(null);
            setOpenOverride(true);
          }}
          className="mx-auto flex h-9 w-full max-w-[220px] items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-[0.85rem] font-bold text-ink transition-colors hover:bg-accent-hover"
        >
          <BarcodeIcon />
          Scan
        </button>
      );
    }
    /*
      Bug found and fixed during the mobile-repair audit, pre-dating this
      pass: step 2 used to render `panelBody` TWICE at once - once in the
      inline card below (which visually sits UNDER the full-screen portal,
      but was never actually removed from the DOM) and again inside
      `mobileCountPage` itself. Both copies were fully live: two "Remove 1"
      buttons, two code inputs, two Post-movement buttons, sharing one set
      of refs between them. A hit-test at the on-screen position of "Remove
      1" was landing on the STALE, invisible copy underneath rather than the
      one actually painted on top - confirmed with `document.querySelectorAll`
      finding two matches, only one of them inside the portal.

      Step 2 is now EXCLUSIVELY the portal - nothing else renders. Step 1
      keeps its own inline card, unchanged.
    */
    if (step === 'count' && product) {
      return createPortal(mobileCountPage, document.body);
    }
    return (
      <>
        <div className="rounded-2xl border border-accent/[0.14] bg-surface p-4">
          <PanelHeader step={step} dismissLabel="Close scanner" onDismiss={() => setOpenOverride(false)} />
          {panelBody}
        </div>
        {createPortal(<>{toastNode}{noticeNodes}</>, document.body)}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          backToScan();
          setLastPosted(null);
          setOpenOverride(true);
        }}
        className="mx-auto flex h-9 w-full max-w-[220px] items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-[0.85rem] font-bold text-ink transition-colors hover:bg-accent-hover"
      >
        <BarcodeIcon />
        Scan
      </button>

      {/* Portalled: opened from a click or the mount effect, both after document.body exists. */}
      {open && createPortal(overlay, document.body)}
    </>
  );
}

/**
 * A small, deliberately unalarming dialog: a title, one line of plain
 * English, and one or two buttons.
 *
 * Neutral surface and border rather than the danger palette - both things
 * that use it (a code read twice, a count that came up short) are normal
 * events in a stocktake, not faults, and styling them like errors was what
 * made the old duplicate warning feel like a telling-off.
 *
 * Exported so mobile-scan-to-use-cell.tsx's own camera-scan flow (Overview's
 * "Scan to use" button) can raise the exact same calm duplicate/shortfall
 * notices without a second copy of this markup.
 */
export function NoticeDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      // Escape takes the safe route: cancel where there is one, otherwise
      // just acknowledge - it must never be the thing that posts a count.
      (onCancel ?? onConfirm)();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel, onConfirm]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="no-print fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
    >
      <div className="w-full max-w-xs rounded-2xl border border-accent/25 bg-surface p-5 text-left">
        <h3 className="font-display text-[1rem] font-medium text-text">{title}</h3>
        <p className="mt-1.5 text-[0.85rem] leading-snug text-text-muted">{body}</p>
        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            onClick={onConfirm}
            className="w-full rounded-lg bg-accent px-4 py-2.5 text-[0.85rem] font-bold text-ink transition-colors hover:bg-accent-hover"
          >
            {confirmLabel}
          </button>
          {cancelLabel && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="w-full rounded-lg border border-accent/30 bg-surface-2 px-4 py-2.5 text-[0.85rem] font-semibold text-accent-strong transition-colors hover:bg-accent/10"
            >
              {cancelLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * "3 of 10" - progress against the pool of codes that existed when
 * counting began (see `expectedTotal` in ScanMovement).
 *
 * This is the readout that makes a count worth taking: a bare running
 * total tells you what you found, but not what you were supposed to find.
 * The remaining figure is spelled out in the product's own unit rather than
 * left as arithmetic, and the bar is there so "nearly done" vs "barely
 * started" is readable without reading the numbers at all.
 *
 * Exported for the same reason as NoticeDialog above - mobile-scan-to-use-
 * cell.tsx's camera flow shows this identical readout as its statusSlot.
 */
export function ScanProgress({ scanned, expected, unit }: { scanned: number; expected: number; unit: string }) {
  const remaining = Math.max(0, expected - scanned);
  const pct = expected > 0 ? Math.min(100, Math.round((scanned / expected) * 100)) : 0;
  const complete = remaining === 0;

  return (
    <div aria-live="polite">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-display text-[1rem] font-bold tabular-nums text-text">
          {scanned.toLocaleString()} of {expected.toLocaleString()}
        </span>
        <span
          className={`text-[0.76rem] font-semibold ${complete ? 'text-accent-strong' : 'text-[#FE5000]'}`}
        >
          {complete
            ? 'All accounted for'
            : `${remaining.toLocaleString()} ${unit} still to scan`}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-soft">
        <div
          className={`h-full rounded-full transition-all duration-300 ${complete ? 'bg-accent' : 'bg-[#FE5000]'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Title plus optional dismiss for whichever frame the scan panel is in.
 * Module-scope rather than a closure inside ScanMovement: a function
 * defined in the component body and called during its own render captures
 * that render's refs, which is precisely what React's rules-of-refs lint
 * forbids - and there is nothing here that needs the closure anyway.
 */
function PanelHeader({
  step,
  dismissLabel,
  onDismiss,
}: {
  step: 'scan' | 'count';
  dismissLabel?: string;
  onDismiss?: () => void;
}) {
  return (
    <div className="mb-3 flex items-start justify-between gap-4">
      <h2 className="font-display text-[1.05rem] font-medium text-text">
        {step === 'scan' ? 'Scan the item' : 'Counting'}
      </h2>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="rounded-lg px-2 py-1 text-text-faint transition-colors hover:bg-neutral-soft hover:text-accent-strong"
        >
          ✕
        </button>
      )}
    </div>
  );
}

/**
 * The "Code number" input shared by both steps: a label, the text field
 * itself (border colour tracks idle/typing/confirmed), a small
 * always-available flip-camera icon inside the field so the operator can
 * switch to the camera mid-type without losing what they've typed, and one
 * primary button below the field, which relabels itself to match what it
 * will actually do: "Scan item" while the field is empty (it opens the
 * camera), "Enter" the moment there is anything typed (it submits that
 * code, same as pressing the Enter key). One button, but never a lie about
 * which of the two things a press is about to do.
 *
 * The button sits BELOW the input rather than beside it: side by side
 * squeezed both into a fraction of the dialog's width, in the one place
 * that most needs room to breathe. Stacked, each gets the full width and
 * its own proper padding.
 *
 * Border colour: the brand orange (#FE5000) at rest, so the field reads as
 * "ready, waiting for you" rather than blending into the rest of the
 * form's default border; red the moment there's unconfirmed text in it, on
 * the same logic as everywhere else in this app that flags "not yet
 * verified"; green only once that text has actually resolved to a real
 * product.
 */
/**
 * Exported alongside NoticeDialog/ScanProgress so scan-session-panel.tsx
 * (Scan to use, and releasing a hold) gets the identical code field -
 * same live validation, same border colours, same flip-to-camera icon -
 * rather than a second, slightly-different copy of the same control.
 */
export function ScanCodeRow({
  value,
  onChange,
  onSubmitCode,
  onOpenCamera,
  confirmed,
  rejected,
  disabled,
  placeholder,
  inputRef,
  expectedProductId,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmitCode: (code: string) => void;
  onOpenCamera: () => void;
  confirmed: boolean;
  /** True only after a submitted code was actually refused - the one thing that earns a red border. */
  rejected?: boolean;
  disabled?: boolean;
  placeholder: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Narrows live validation to the item being counted; undefined on the first, identifying scan. */
  expectedProductId?: string;
}) {
  const hasText = value.trim() !== '';
  /*
    Whether a camera can be opened AT ALL - false over plain http, where
    the browser doesn't expose the API. Drives two things below: the
    primary button stops routing to a camera dialog that can only fail,
    and the flip-to-camera icon stops offering a control that does nothing.
  */
  const cameraAvailable = useCameraAvailable();

  /*
    Live validation as the operator types. Half a code is not a wrong code -
    it's an unfinished one - so a red border the whole way through typing
    cried wolf on every single character and made the one border colour that
    should mean something ("this was refused") mean nothing. Now: grey while
    there is text that doesn't resolve yet, green the moment it matches a
    real, still-available code, and red ONLY once a submitted code has
    actually been refused.

    Debounced rather than fired per keystroke: a USB scanner types a whole
    code in a few milliseconds, and a request per character would be a dozen
    round trips to answer a question only the last one can answer. The
    request counter guards against out-of-order replies - a slow check on
    "600124" must not overwrite a fresh one on the finished code.
  */
  /*
    Stores WHICH code last checked out as valid, not a bare boolean. That
    makes the flag self-invalidating: the moment the field's text differs
    from the string that was validated, the comparison below is false again
    with nothing to reset. A boolean would need clearing on every keystroke,
    which is exactly the synchronous setState-in-an-effect React warns about
    - and would flash green for a frame on the character after a valid code.
  */
  const [validatedCode, setValidatedCode] = useState<string | null>(null);
  const checkSeqRef = useRef(0);

  useEffect(() => {
    const code = value.trim();
    if (!code) return;
    const seq = ++checkSeqRef.current;
    const timer = setTimeout(async () => {
      const res = await checkCodeAction(code, expectedProductId);
      // Out-of-order guard: a slow check on a half-typed code must not
      // land after, and overwrite, a fresh one on the finished code.
      if (seq === checkSeqRef.current && res.valid) setValidatedCode(code);
    }, 180);
    return () => clearTimeout(timer);
  }, [value, expectedProductId]);

  const isGreen = confirmed || (hasText && validatedCode === value.trim());

  /*
    Driven by inline `style`, not a Tailwind class, and this is deliberate,
    not a style preference. `.border-danger`, `.border-[#22c55e]` and
    `.border-[#FE5000]` all compile into the same `@layer utilities` and are
    swapped on and off this exact element every keystroke - and under that
    specific combination (rapid class swaps on one live node, all competing
    for the same `border-color` property from the same cascade layer) the
    browser was observed getting stuck showing a stale colour after a swap,
    on a plain reload with nothing else going on. An inline style always
    wins the cascade outright, regardless of any class, layer, or specificity
    question, which sidesteps the whole failure mode rather than explaining
    it. The ring (a box-shadow, a different property, never seen the issue)
    stays a Tailwind class below.
  */
  const borderColor = !hasText
    ? '#FE5000'
    : isGreen
      ? '#22c55e'
      : rejected
        ? 'var(--danger)'
        // Neutral grey: "not finished yet", which is what a half-typed code is.
        : 'var(--text-faint)';
  const ringClass = !hasText
    ? 'focus:ring-[#FE5000]/20'
    : isGreen
      ? 'bg-[#22c55e]/[0.07] focus:ring-[#22c55e]/20'
      : rejected
        ? 'focus:ring-danger/20'
        : 'focus:ring-accent/20';

  return (
    <div className="flex flex-col">
      <span className="mb-1.5 text-[0.75rem] font-semibold text-text-muted">Code number</span>
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          autoComplete="off"
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            onSubmitCode(e.currentTarget.value);
          }}
          style={{ borderColor }}
          className={`w-full rounded-xl border-2 bg-surface-2 py-3.5 ${cameraAvailable ? 'pr-14' : 'pr-4'} pl-4 font-mono-brand text-[1rem] tracking-wide text-text placeholder:font-body placeholder:text-[0.85rem] placeholder:tracking-normal placeholder:text-text-faint transition-colors focus:outline-none focus:ring-[3px] disabled:opacity-60 ${ringClass}`}
        />
        {/*
          The "change my mind, switch to camera" escape hatch - shown
          whatever is or isn't typed, but only when there is actually a
          camera to switch to.
        */}
        {cameraAvailable && (
        <button
          type="button"
          aria-label="Switch to camera scan"
          title="Switch to camera scan"
          disabled={disabled}
          onClick={onOpenCamera}
          className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg border border-accent/20 bg-surface-3 text-text-muted transition-colors hover:border-accent/50 hover:bg-neutral-soft hover:text-accent-strong disabled:opacity-50"
        >
          {/*
            eslint-disable-next-line @next/next/no-img-element -- a small
            static public asset inside a button; next/image's optimizer buys
            nothing here. `brand-logo` is the same black-art/invert-per-theme
            trick the header logo already uses (see globals.css) - white on
            dark, black on light - so this stays legible in both without a
            second icon to draw and maintain.
          */}
          <img src="/flipicon.png" alt="" aria-hidden="true" className="brand-logo h-5 w-5 object-contain" />
        </button>
        )}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (hasText) {
            onSubmitCode(value);
          } else if (cameraAvailable) {
            onOpenCamera();
          } else {
            // No camera on this connection - put the cursor where a USB
            // scanner or a typed code can still get the job done, rather
            // than opening a dialog whose only content is an error.
            inputRef?.current?.focus();
          }
        }}
        className="mt-3 w-full rounded-xl bg-accent px-4 py-3 text-[0.92rem] font-bold text-ink shadow-[0_1px_0_0_rgba(0,0,0,0.15)] transition-colors hover:bg-accent-hover disabled:opacity-60"
      >
        {hasText ? 'Enter' : cameraAvailable ? 'Scan item' : 'Type a code'}
      </button>
      {!cameraAvailable && (
        <p className="mt-2 text-[0.75rem] leading-snug text-text-faint">
          Camera scanning needs a secure (https) address - this page is on plain http, so the
          browser won&apos;t allow it. Type the code number, or use a USB scanner.
        </p>
      )}
    </div>
  );
}

/**
 * The "wrong item" toast: drops in from the top edge of the screen and
 * fades in, sits for a few seconds, then the parent unmounts it (see
 * `TOAST_MS` / `showToast` above). Anchored to the TOP rather than the
 * bottom so it appears where the operator's eyes already are - looking at
 * the code field and the camera view, both up near the top of the dialog -
 * instead of below everything, easy to miss while scanning.
 *
 * The mount-then-transition dance below (render off-screen, flip a class on
 * the next tick) is a plain Tailwind `transition` rather than a CSS
 * `@keyframes` animation - this codebase doesn't use styled-jsx anywhere
 * else, every other motion in the app (the theme toggle, hover states,
 * dialogs) is a Tailwind `transition-*` utility, and pulling in styled-jsx
 * for one component would be a second, inconsistent way of doing the same
 * job.
 */
function MismatchToast({ message }: { message: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-0 top-6 z-[60] flex justify-center px-4"
    >
      <div
        className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border-2 border-danger/60 bg-surface px-5 py-4 text-[0.95rem] font-semibold text-danger-text shadow-[0_16px_40px_-8px_rgba(0,0,0,0.55)] transition-all duration-200 ease-out ${
          shown ? 'translate-y-0 opacity-100' : '-translate-y-4 opacity-0'
        }`}
      >
        <span className="flex-none scale-125">
          <WarningIcon />
        </span>
        {message}
      </div>
    </div>
  );
}

/**
 * "Remove 1", now aware of what it's removing.
 *
 * With exactly one item scanned there is nothing to choose between, so a
 * bare click removes it directly - unchanged from before. With more than
 * one, a click instead opens a picker listing every individual scan (most
 * recent first, each timestamped), so the operator removes the specific one
 * that was a mistake rather than always "whichever was last", which is not
 * necessarily the one they meant to undo if a second wrong scan slipped in
 * between.
 */
function RemoveOneControl({
  events,
  onRemoveLast,
  onRemoveSpecific,
  disabled,
  size = 'small',
}: {
  events: { id: number; at: string; code: string }[];
  onRemoveLast: () => void;
  onRemoveSpecific: (id: number) => void;
  disabled?: boolean;
  size?: 'small' | 'large';
}) {
  const [open, setOpen] = useState(false);
  const hasChoice = events.length > 1;

  const buttonClass =
    size === 'large'
      ? 'flex flex-none items-center gap-1.5 rounded-lg border border-accent/30 bg-surface-2 px-3 py-2 text-[0.8rem] font-semibold text-text-muted transition-colors hover:border-danger/60 hover:text-danger-text disabled:opacity-40'
      : 'flex flex-none items-center gap-1.5 rounded-lg border border-accent/30 bg-surface-2 px-2.5 py-1.5 text-[0.76rem] font-semibold text-text-muted transition-colors hover:border-danger/60 hover:text-danger-text disabled:opacity-40';

  return (
    <div className="relative flex-none">
      <button
        type="button"
        onClick={() => (hasChoice ? setOpen((o) => !o) : onRemoveLast())}
        disabled={disabled}
        aria-haspopup={hasChoice ? 'listbox' : undefined}
        aria-expanded={hasChoice ? open : undefined}
        className={buttonClass}
      >
        <MinusIcon />
        Remove 1
      </button>

      {open && hasChoice && (
        <>
          {/* Click-outside-to-close. Transparent, sits below the picker, above everything else. */}
          <button
            type="button"
            aria-label="Close"
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="listbox"
            aria-label="Choose which scan to remove"
            className="absolute top-full right-0 z-20 mt-1.5 w-72 overflow-hidden rounded-xl border border-accent/30 bg-surface shadow-[0_16px_40px_-12px_rgba(0,0,0,0.5)]"
          >
            <div className="border-b border-accent/10 px-3 py-2 text-[0.7rem] font-semibold uppercase tracking-wide text-text-faint">
              Remove which scan?
            </div>
            <ul className="max-h-56 overflow-y-auto">
              {[...events].reverse().map((event, i) => (
                <li key={event.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveSpecific(event.id);
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-[0.82rem] text-text transition-colors hover:bg-danger/10 hover:text-danger-text"
                  >
                    {/*
                      The code itself, not just "Scan #3". Two scans a second
                      apart are indistinguishable by number and time, and the
                      whole reason to remove a specific one is that you know
                      WHICH physical label went in wrong - so the label's own
                      code is the only thing that identifies it. Monospaced
                      and wrapped so a long code stays readable rather than
                      being cut off mid-serial.
                    */}
                    <span className="min-w-0">
                      <span className="block font-mono-brand text-[0.78rem] break-all text-text">
                        {event.code}
                      </span>
                      <span className="block text-[0.72rem] text-text-faint">
                        Scan #{events.length - i} · {event.at}
                      </span>
                    </span>
                    <span className="flex-none">
                      <MinusIcon />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

function BarcodeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-4 w-4">
      <path d="M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14" />
    </svg>
  );
}

/** Deliberately a QR square, not the barcode bars above: the two buttons swap places, and they must not look like the same action. */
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

/*
 * The flip-camera glyph used to be hand-drawn SVG here, through several
 * redesigns chasing legibility (a circular-refresh arc, then a camera
 * silhouette + thin arrow, then a camera + badge) - all still too fiddly to
 * read as "switch to camera" at 20px. It's now the supplied `flipicon.png`
 * asset (public/flipicon.png, converted from the source JPEG to a
 * transparent PNG so it can invert per theme via the shared `brand-logo`
 * class - see its usage in ScanCodeRow above), which draws the same idea -
 * a camera with a loop arrow around it - clearly enough to need no further
 * tuning.
 */

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 flex-none">
      <path d="M12 9v4M12 17h.01" />
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" className="h-4 w-4">
      <path d="M5 12h14" />
    </svg>
  );
}

