'use client';

import { useState } from 'react';
import { ScanMovement } from '@/app/dashboard/scan-movement';
import { RequestQrButton } from '@/app/dashboard/request-qr-button';
import { useIsMobile } from '@/lib/ui/use-is-mobile';
import { inputClass, selectClass } from '@/lib/ui/form-control-classes';
import type { Product, Warehouse } from '@/lib/domain/inventory';

const MOVEMENT_LABELS: Record<string, string> = {
  receipt: 'Receipt (GRN)',
  dispatch: 'Dispatch (sale)',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out',
  adjustment: 'Adjustment (found)',
  write_off: 'Write-off',
};

/**
 * Every field is controlled here rather than left to the DOM, because the
 * Scan flow both reads and writes them: scanning sets Product, and the
 * quantity/cost typed in the scan dialog are the same values shown in the
 * form. Keeping one source of truth means the form can never display
 * something different from what actually gets posted.
 *
 * There is no submit button - Scan is the action (see ScanMovement). The
 * fields stay visible and editable so the operator can see and adjust the
 * whole movement before the scan commits it.
 */
export function RecordMovementForm({
  products,
  warehouses,
  qrCounts: qrCountsProp,
  canManageCatalogue,
  canEditUnitCost,
}: {
  products: Product[];
  warehouses: Warehouse[];
  /** Initial "available" count per product id, from the server - see dashboard/page.tsx. Kept in sync locally after that; see qrCounts state below. */
  qrCounts: Record<string, number>;
  /** Admins get the full Product catalogue/labels flow instead of Request QR - see request-qr-button.tsx. */
  canManageCatalogue: boolean;
  /**
   * `manage_pricing` - the same permission PriceCell gates the catalogue's
   * price editor behind. Decides whether this form's own Unit cost field
   * (below) and the counting panel's (ScanMovement) render editable,
   * read-only, or - on mobile, for non-admin - not at all. Presentation
   * only: recordMovementAction and postScanAction both re-check this
   * server-side, so a forged request still gets refused.
   */
  canEditUnitCost: boolean;
}) {
  /*
    Deliberately NOT defaulted to the first product. A pre-picked product is
    a guess presented as an answer: post a movement without noticing the
    select and the stock lands against whatever happened to sort first.
    Empty until either the operator picks one or - the normal path - a scan
    identifies it and fills this in.
  */
  const [productId, setProductId] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [movementType, setMovementType] = useState('receipt');
  const [quantity, setQuantity] = useState('1');
  const [unitCost, setUnitCost] = useState('0');
  const [posted, setPosted] = useState<string | null>(null);

  /*
    The server's snapshot, adjusted locally the instant something on THIS
    screen changes it - a consumed or released scan (via ScanMovement's
    onQrCountDelta below), or a fresh Request QR batch - rather than
    re-fetching from the server for a number this component already knows
    the delta of. A real cross-tab change (another operator scanning the
    same product elsewhere) only shows up on the next full page load, same
    as everything else on this page.
  */
  const [qrCounts, setQrCounts] = useState(qrCountsProp);

  /*
    Fixed during the mobile-repair audit: this used to also count a
    product's legacy `barcode` field (kept for demo/seed products created
    before per-unit QR codes existed), so the scanner would open even when
    every "QR (n)" figure on the page read (0) - directly contradicting
    what those badges tell the operator. `lookupBarcodeAction` still
    resolves a legacy barcode if one is typed - that low-level fallback is
    untouched - but the gate that decides whether the scanner even OFFERS
    itself now matches the number actually shown everywhere else: only
    generated codes count.
  */
  const hasQrCodes = Object.values(qrCounts).some((n) => n > 0);
  const selectedProduct = products.find((p) => p.id === productId) ?? null;
  const selectedAvailable = qrCounts[productId] ?? 0;

  /*
    One <ScanMovement>, two possible positions - never both, or there would
    be two scanners with two independent counts and two camera streams.

    On a phone this is the first thing under the stat tiles and above the
    movement fields, because the phone IS the scanner: the operator is
    holding it up to a label, not filling in a form first. On desktop it
    stays in the grid where the submit button used to be, with the fields
    read before the scan that commits them.
  */
  const isMobile = useIsMobile();
  const scanMovement = (
    <ScanMovement
      warehouseId={warehouseId}
      movementType={movementType}
      quantity={quantity}
      unitCost={unitCost}
      canEditUnitCost={canEditUnitCost}
      hasQrCodes={hasQrCodes}
      // This form is the Overview's, and the stored preference is
      // worded as "on Overview" - so this is the one place that opts in.
      autoOpen
      onQuantityChange={setQuantity}
      onUnitCostChange={setUnitCost}
      onProductIdentified={setProductId}
      onPosted={setPosted}
      onQrCountDelta={(pid, delta) => setQrCounts((prev) => ({ ...prev, [pid]: (prev[pid] ?? 0) + delta }))}
    />
  );

  /*
    Scan and Request QR as one centred pair - the exact same element tree
    on mobile and desktop, not two hand-styled versions that could drift
    apart from each other. `canManageCatalogue` hides Request QR the same
    way on both: admins reach QR generation through the Product catalogue
    instead (see request-qr-button.tsx's doc comment).
  */
  const scanRequestPair = (
    <div className="flex flex-wrap items-center justify-center gap-3">
      {/*
        No width-capping wrapper here (there used to be one) - it doesn't
        just size the trigger button, it also caps whatever ScanMovement
        renders, and on mobile that includes the fully expanded scan panel,
        not just the collapsed pill. Desktop's expanded state never showed
        this because it portals straight to document.body, escaping any
        ancestor's width; mobile's doesn't. Each trigger now carries its
        own max-w-[220px] instead (see scan-movement.tsx / request-qr-button.tsx),
        so only the compact buttons are capped, never the open panel.
      */}
      {scanMovement}
      {!canManageCatalogue && <RequestQrButton products={products} defaultProductId={productId} />}
    </div>
  );

  /*
    Mobile skips the movement-entry FORM, not the scanner controls.

    The form's fields - product, store, type, quantity, unit cost - are all
    things a scan either fills in for you (product) or asks for at the
    point it matters (quantity and cost, on the counting screen). On a
    phone they were five controls to scroll past before reaching the
    thing the phone is there to do. So on mobile there is no card, no
    heading, no fields - just the same centred Scan / Request QR pair
    desktop shows beside those fields, collapsed to a small trigger until
    tapped (or auto-opened) rather than a form.

    Reserve / Request and Scan-to-use also live on the Inventory manager
    table below, so nothing here is the only way to reach anything.
  */
  if (isMobile) {
    return (
      <div className="flex flex-col gap-6">
        {hasQrCodes ? (
          scanRequestPair
        ) : (
          <div className="rounded-2xl border border-accent/40 bg-accent/[0.08] px-4 py-3">
            <p className="text-[0.85rem] font-semibold text-text">No QR codes yet</p>
            <p className="mt-1 text-[0.82rem] leading-snug text-text-muted">
              {canManageCatalogue
                ? 'Nothing can be scanned until your products carry a code. Create the QR codes, print the label sheet, and stick a label on the stock - then scanning it here will find it.'
                : 'Nothing can be scanned until your products carry a code. Ask an admin to generate and print them, or request some yourself below.'}
            </p>
            {/*
              Fixed during the final audit: this used to say "use Request QR
              on the Inventory manager below", but RequestQrButton was only
              ever mounted in the desktop branch above - on mobile there was
              no Request QR anywhere, so a non-admin reading this had nowhere
              to go. Same fix as the desktop banner: admins get the direct
              link to Product labels; everyone else gets the actual button.
            */}
            {canManageCatalogue ? (
              <a
                href="/dashboard/labels"
                className="mt-2.5 inline-flex items-center gap-1.5 text-[0.82rem] font-semibold text-accent-strong underline underline-offset-2 hover:no-underline"
              >
                Go to Product labels to create them
              </a>
            ) : (
              <div className="mt-2.5">
                <RequestQrButton products={products} />
              </div>
            )}
          </div>
        )}

        {posted && (
          <p role="status" className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[0.82rem] text-accent-strong">
            {posted}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border border-accent/[0.14] bg-surface p-5">
      <h2 className="mb-1 font-display text-[1.05rem] font-medium text-text">Record a stock movement</h2>
      <p className="mb-4 text-[0.83rem] text-text-muted">
        Set the store, type and cost, then scan. The scan identifies the product from the catalogue,
        confirms the quantity, and posts it - re-deriving on-hand and weighted-average cost through the
        same engine goods receiving, requisitions, transfers and write-offs all use.
      </p>

      {/*
        Shown instead of letting anyone reach the scanner. The Scan button
        itself also becomes "Create QR codes" (see ScanMovement) - this banner
        is the reason why, spelled out where there is room for it, since a
        button label alone can't explain that labels have to be printed and
        stuck on the stock before any of this works.
      */}
      {!hasQrCodes && (
        <div className="mb-4 rounded-xl border border-accent/40 bg-accent/[0.08] px-4 py-3">
          <p className="text-[0.85rem] font-semibold text-text">No QR codes yet</p>
          <p className="mt-1 text-[0.82rem] leading-snug text-text-muted">
            Nothing can be scanned until your products carry a code. Create the QR codes, print the
            label sheet, and stick a label on the stock - then scanning it here will find it.
          </p>
          <a
            href="/dashboard/labels"
            className="mt-2.5 inline-flex items-center gap-1.5 text-[0.82rem] font-semibold text-accent-strong underline underline-offset-2 hover:no-underline"
          >
            Go to Product labels to create them
          </a>
        </div>
      )}

      {/*
        Same five-column layout the form has always had, with Scan taking the
        place the submit button used to occupy - on its own centred row at the
        end (see the comment on it below), so nothing about which fields are
        rendered can shift it off centre.
      */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="flex flex-col gap-1.5 lg:col-span-2">
          <span className="text-[0.75rem] font-semibold text-text-muted">Product</span>
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            className={selectClass}
          >
            <option value="" disabled>
              Choose a product…
            </option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} - {p.name}
              </option>
            ))}
          </select>
          {/*
            How many of THIS product's generated codes are still unscanned -
            the number that actually matters before a receiving run: enough
            of them, or go get more (Request QR / Product labels) first.
            `aria-live` because it changes without a page reload, as scans
            consume codes and Remove 1 releases them (see onQrCountDelta).
          */}
          <span aria-live="polite" className="text-[0.72rem] text-text-faint">
            {selectedAvailable > 0
              ? `${selectedAvailable.toLocaleString()} QR code${selectedAvailable === 1 ? '' : 's'} available`
              : selectedProduct?.barcode
                ? 'Scannable via its catalogue barcode'
                : 'No QR codes available yet'}
          </span>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.75rem] font-semibold text-text-muted">Store</span>
          <select
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className={selectClass}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.75rem] font-semibold text-text-muted">Type</span>
          <select
            value={movementType}
            onChange={(e) => setMovementType(e.target.value)}
            className={selectClass}
          >
            {Object.entries(MOVEMENT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.75rem] font-semibold text-text-muted">Quantity</span>
          <input
            type="number"
            min="0.001"
            step="0.001"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            placeholder="0"
            className={inputClass}
          />
        </label>

        {/*
          Unit cost only exists once there is a product for it to be the cost
          OF. Before that it was a field asking for the price of nothing -
          and for a non-admin it rendered as "Set from existing stock cost",
          a sentence about a product that hadn't been chosen yet. Picking the
          product is the first step; the price follows from it.
        */}
        {productId && (
        <label className="flex flex-col gap-1.5 lg:col-start-1">
          <span className="text-[0.75rem] font-semibold text-text-muted">Unit cost (R)</span>
          {canEditUnitCost ? (
            <input
              type="number"
              min="0"
              step="0.01"
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              placeholder="0.00"
              className={inputClass}
            />
          ) : (
            /*
              A plain, non-interactive div - not a disabled <input>. A
              disabled input still carries the typed value in the DOM and
              submits it if the `disabled` attribute is ever stripped
              (devtools, a stray re-render); this element has no value to
              strip a lock off. The server is the real boundary either way
              (recordMovementAction/postScanAction both re-check
              manage_pricing), but the UI should not dangle a control that
              *looks* editable in front of someone who can't use it.
            */
            <div
              title="Only an administrator can change unit cost"
              className="flex h-9 items-center rounded-lg border border-accent/[0.14] bg-surface-3 px-3 text-[0.88rem] text-text-faint"
            >
              Set from existing stock cost
            </div>
          )}
        </label>
        )}

        {/*
          Scan sits on its OWN full-width row, centred across all five
          columns - not parked in the cells that happened to be free beside
          Unit cost.

          The old placement (`lg:col-start-3 lg:col-span-3`) centred the
          button within columns 3-5, which is right of the form's actual
          centre, and it moved again depending on whether Unit cost was
          rendered at all. Spanning the full row means "centred" is the grid's
          own centre and stays there whatever else is or isn't on the row
          above - which is what an admin (no Request QR's button beside it)
          sees.
        */}
        <div className="flex justify-center lg:col-span-5">{scanRequestPair}</div>

      </div>

      {posted && (
        <p role="status" className="mt-4 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[0.82rem] text-accent-strong">
          {posted}
        </p>
      )}
      </div>
    </div>
  );
}
