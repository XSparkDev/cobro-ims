'use server';

/**
 * Server Functions behind the scan station (`/dashboard/scan`).
 *
 * These are the only things on the page that touch stock. A scan-in posts a
 * real `receipt` movement and a scan-out posts a real `dispatch` movement,
 * both through `stockMovementRepository.record` — the same single write path
 * GRN receiving, requisition issuing, transfers and write-offs go through, so
 * the ledger snapshot and weighted-average cost are re-derived by the
 * inventory engine rather than being poked directly. Every posted movement is
 * stamped `referenceType: 'scan_station'` so the audit log shows where it came
 * from.
 *
 * Like every other mutating action in the app, these re-check the session and
 * the caller's permission themselves rather than trusting that the form was
 * only reachable from an authenticated page.
 */

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import {
  auditLogRepository,
  productRepository,
  qrCodeRepository,
  stockLedgerRepository,
  stockMovementRepository,
  warehouseRepository,
} from '@/lib/data';
import { checkPermission, hasPermission, type Permission } from '@/lib/permissions';
import { canSeeCosts } from '@/lib/costs';
import type { Product } from '@/lib/domain/inventory';

export type ScanDirection = 'in' | 'out';

export interface ScanStockRow {
  warehouseId: string;
  warehouseCode: string;
  quantityOnHand: number;
  quantityReserved: number;
  weightedAverageCost: number;
}

export interface ScanProductView {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  unitOfMeasure: string;
  reorderPoint: number | null;
  /** The product's standing price. Null when unpriced, or withheld when the caller may not see costs. */
  unitPrice: number | null;
  /** False when this caller is not permitted to see money - the UI shows a placeholder rather than a number. */
  costsVisible: boolean;
  rows: ScanStockRow[];
  totalOnHand: number;
}

export interface ScanPosted {
  movementId: string;
  direction: ScanDirection;
  quantity: number;
  warehouseId: string;
  warehouseCode: string;
  unitCost: number;
  onHandAfter: number;
  wacAfter: number;
}

export interface ScanResult {
  ok: boolean;
  message: string;
  barcode: string;
  /** Populated whenever the barcode resolved, whether or not a movement posted. */
  product: ScanProductView | null;
  /** Only set when a stock movement was actually written. */
  posted: ScanPosted | null;
  /**
   * True only when the barcode was well-formed but matched no catalogue
   * product - specifically not true for a permission denial, an expired
   * session, or a bad quantity/warehouse. The UI uses this (rather than
   * inferring "not found" from `!product` + a non-empty barcode, or worse,
   * from matching the message text) to show its "not a recognised Cobro
   * product" panel only for a genuine catalogue miss, never for a scan that
   * *did* match a real product but was blocked for some other reason.
   */
  notFound: boolean;
  /**
   * True only for the specific Scan IN failure where the product has no
   * existing stock at that warehouse (so there's no weighted-average cost
   * to fall back on) and no unit cost was supplied. Without this, an
   * operator's only feedback is the error text - which they'll often miss
   * mid-scan - and the natural response is to just rescan the same barcode,
   * which fails identically every time until they happen to notice the
   * message and go find the Unit cost field themselves. The UI uses this
   * flag to focus that field directly instead.
   */
  needsUnitCost: boolean;
  /**
   * True only when the scanned code matched a real, generated
   * ProductQrCode that had already been flipped to 'used' by an earlier
   * scan - Cobro's actual duplicate-scan guard. Distinct from `notFound`:
   * the code is real, it just can't be counted again. The UI uses this to
   * show "already scanned" rather than "not a recognised product", which
   * would send the operator looking for a barcode problem that isn't there.
   */
  alreadyUsed: boolean;
  /**
   * True only when `expectedProductId` was passed and the code resolved to
   * a DIFFERENT product. The code itself is left untouched in this case -
   * still 'available' if it was a per-unit row - specifically so a mis-scan
   * while counting one item never consumes some other product's label.
   */
  wrongProduct: boolean;
  /**
   * How many of this product's codes are still 'available' AFTER this
   * lookup. The counting screen turns this into "3 of 10" by adding back
   * the ones it has already consumed itself - see `expectedTotal` in
   * scan-movement.tsx. Zero for a legacy barcode, which has no pool.
   */
  availableQrCount: number;
  /**
   * Set only when this lookup consumed a per-unit QR code (flipped it to
   * 'used'). The caller keeps it so an over-scan correction (Remove 1) can
   * release the exact same code back to 'available' via `releaseQrCodeAction`
   * - never any other row, and never the shared legacy `product.barcode`,
   * which isn't a generated row and has nothing to release.
   */
  qrCodeId: string | null;
}

/**
 * USB scanners emulate a keyboard and often append a carriage return, a
 * newline, or a tab as their "end of scan" suffix; camera decodes can carry
 * leading/trailing whitespace from the symbol's payload. Strip all of it so a
 * scan and a typed barcode resolve identically.
 */
function normaliseScan(raw: string): string {
  return raw.replace(/[\r\n\t]/g, '').trim();
}

function failure(
  message: string,
  barcode = '',
  extra: Partial<Pick<ScanResult, 'notFound' | 'needsUnitCost' | 'alreadyUsed' | 'wrongProduct'>> = {}
): ScanResult {
  return {
    ok: false,
    message,
    barcode,
    product: null,
    posted: null,
    notFound: false,
    needsUnitCost: false,
    alreadyUsed: false,
    wrongProduct: false,
    availableQrCount: 0,
    qrCodeId: null,
    ...extra,
  };
}

/**
 * Where else this product actually has stock, for the scan-out failure
 * messages below. "Only 0 on hand, can't scan out 5" is technically
 * accurate but leaves the real question - is this the wrong warehouse, or
 * is the item genuinely out of stock everywhere? - for the operator to go
 * find out themselves. This answers it in the same message.
 */
async function stockElsewhere(productId: string, excludeWarehouseId: string): Promise<string> {
  const [warehouses, ledger] = await Promise.all([warehouseRepository.list(), stockLedgerRepository.listAll()]);
  const warehouseByCode = new Map(warehouses.map((w) => [w.id, w.code]));
  const elsewhere = ledger
    .filter((e) => e.productId === productId && e.warehouseId !== excludeWarehouseId && e.quantityOnHand > 0)
    .map((e) => ({ code: warehouseByCode.get(e.warehouseId) ?? e.warehouseId, quantityOnHand: e.quantityOnHand }))
    .sort((a, b) => b.quantityOnHand - a.quantityOnHand);

  if (elsewhere.length === 0) return 'No warehouse currently holds any stock of it.';
  return `It does have stock at ${elsewhere.map((w) => `${w.code} (${w.quantityOnHand.toLocaleString()})`).join(', ')}.`;
}

async function buildProductView(product: Product): Promise<ScanProductView> {
  const [warehouses, ledger] = await Promise.all([
    warehouseRepository.list(),
    stockLedgerRepository.listAll(),
  ]);
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));

  const rows: ScanStockRow[] = ledger
    .filter((entry) => entry.productId === product.id)
    .map((entry) => ({
      warehouseId: entry.warehouseId,
      warehouseCode: warehouseById.get(entry.warehouseId)?.code ?? entry.warehouseId,
      quantityOnHand: entry.quantityOnHand,
      quantityReserved: entry.quantityReserved,
      weightedAverageCost: entry.weightedAverageCost,
    }))
    .sort((a, b) => a.warehouseCode.localeCompare(b.warehouseCode));

  // Costs are withheld at the source rather than hidden in the UI: if the
  // caller may not see money, the numbers never leave the server, so they
  // cannot be read out of the network response either.
  const session = await getSession();
  const costsVisible = await canSeeCosts(session);

  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    barcode: product.barcode,
    unitOfMeasure: product.unitOfMeasure,
    reorderPoint: product.reorderPoint,
    unitPrice: costsVisible ? product.unitPrice : null,
    costsVisible,
    rows: costsVisible ? rows : rows.map((r) => ({ ...r, weightedAverageCost: 0 })),
    totalOnHand: rows.reduce((sum, row) => sum + row.quantityOnHand, 0),
  };
}

/**
 * Resolve a scanned code to a product and its stock, without posting
 * anything.
 *
 * Two kinds of code can arrive here, and they behave differently on
 * purpose:
 *
 *   - A product's legacy `barcode` (one shared string per product, set on
 *     the catalogue) - matches every time it's scanned, same as always.
 *     This is what keeps every product seeded before per-unit QR codes
 *     existed still scannable.
 *   - A generated `ProductQrCode.code` (one row per physical label, never
 *     reused) - matches only ONCE. The instant it resolves here it is
 *     flipped to 'used' (see `qrCodeRepository.markUsed`), which is what
 *     makes scanning the same sticker a second time fail with `alreadyUsed`
 *     rather than silently counting the same unit twice. Scan-movement's
 *     counting screen relies on exactly this: each further scan while
 *     counting calls back into this same function, so a genuine second unit
 *     (a different code) keeps working while an accidental re-scan of the
 *     first sticker does not.
 *
 * `expectedProductId` is passed by the counting screen (never by the first,
 * identifying scan - nothing is pinned yet there). When the code resolves
 * to some OTHER product, the code is left exactly as it was - a per-unit
 * row is NOT marked used - and the result comes back as `wrongProduct`
 * instead of `ok`. Without that guard, mis-scanning a different product's
 * label while counting this one would burn a real code that product still
 * needs.
 */
export async function lookupBarcodeAction(rawBarcode: string, expectedProductId?: string): Promise<ScanResult> {
  const session = await getSession();
  if (!session) return failure('Your session has expired. Please sign in again.');

  const barcode = normaliseScan(rawBarcode);
  if (!barcode) return failure('Nothing was scanned.');

  const legacyProduct = await productRepository.getByBarcode(barcode);
  if (legacyProduct) {
    if (expectedProductId && legacyProduct.id !== expectedProductId) {
      return { ...failure('That code belongs to a different product.', barcode), wrongProduct: true };
    }
    const view = await buildProductView(legacyProduct);
    return {
      ok: true,
      message: `${legacyProduct.sku} - ${legacyProduct.name}`,
      barcode,
      product: view,
      posted: null,
      notFound: false,
      needsUnitCost: false,
      alreadyUsed: false,
      wrongProduct: false,
      availableQrCount: await qrCodeRepository.countAvailable(legacyProduct.id),
      qrCodeId: null,
    };
  }

  const qrCode = await qrCodeRepository.getByCode(barcode);
  if (!qrCode) {
    return { ...failure(`No product matches barcode ${barcode}.`, barcode), notFound: true };
  }
  if (qrCode.status === 'used') {
    return {
      // Short and calm on purpose. This is the single most common thing to
      // happen while counting - a sticker read twice - and it costs nothing:
      // the count simply doesn't move. The old wording ran to two sentences
      // and sent the operator off to find an admin, which made a non-event
      // read like a fault.
      ...failure('Already scanned.', barcode),
      alreadyUsed: true,
    };
  }
  if (expectedProductId && qrCode.productId !== expectedProductId) {
    // Left 'available' on purpose - see the doc comment above.
    return { ...failure('That code belongs to a different product.', barcode), wrongProduct: true };
  }

  const product = await productRepository.getById(qrCode.productId);
  if (!product) {
    // The product behind this code was deleted after the code was
    // generated - not a real scenario today (products aren't deletable),
    // but a code pointing nowhere should still fail cleanly rather than throw.
    return { ...failure(`No product matches barcode ${barcode}.`, barcode), notFound: true };
  }

  await qrCodeRepository.markUsed(qrCode.code);
  const view = await buildProductView(product);
  return {
    ok: true,
    message: `${product.sku} - ${product.name}`,
    barcode,
    product: view,
    posted: null,
    notFound: false,
    needsUnitCost: false,
    alreadyUsed: false,
    wrongProduct: false,
    availableQrCount: await qrCodeRepository.countAvailable(product.id),
    qrCodeId: qrCode.id,
  };
}

/**
 * Live "does this code exist yet?" check for the Code number field, run as
 * the operator types rather than only on submit.
 *
 * Purely advisory - it decides a border colour, nothing else, and never
 * consumes a code the way `lookupBarcodeAction` does. That separation is
 * the point: typing the first six characters of a real code must not burn
 * it, so validation and consumption cannot be the same call.
 *
 * `expectedProductId` narrows it to the item being counted, so a code
 * belonging to some other product reads as "not right yet" rather than
 * turning green a moment before being refused.
 */
export async function checkCodeAction(
  rawCode: string,
  expectedProductId?: string
): Promise<{ valid: boolean }> {
  const session = await getSession();
  if (!session) return { valid: false };

  const code = normaliseScan(rawCode);
  if (!code) return { valid: false };

  const legacyProduct = await productRepository.getByBarcode(code);
  if (legacyProduct) {
    return { valid: !expectedProductId || legacyProduct.id === expectedProductId };
  }

  const qrCode = await qrCodeRepository.getByCode(code);
  if (!qrCode) return { valid: false };
  // An already-used code is a real code, but not one this field can accept -
  // green would be a promise the next Enter press won't keep.
  if (qrCode.status === 'used') return { valid: false };
  return { valid: !expectedProductId || qrCode.productId === expectedProductId };
}

/**
 * Compensating action for an over-scan correction: releases one per-unit
 * code back to 'available' so it can genuinely be scanned again. Called
 * only from "Remove 1" in scan-movement.tsx, and only with a `qrCodeId`
 * that lookup itself returned - never with an arbitrary id, since nothing
 * else in the UI has one to offer.
 */
export async function releaseQrCodeAction(code: string): Promise<{ ok: boolean; message: string | null }> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };
  try {
    await qrCodeRepository.markAvailable(code);
    return { ok: true, message: null };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not release that QR code.' };
  }
}

export interface PostScanInput {
  barcode: string;
  direction: ScanDirection;
  warehouseId: string;
  quantity: number;
  /** Scan-in only. Omitted/zero falls back to the ledger's current WAC. */
  unitCost?: number | null;
}

/**
 * Posts one scan as a real stock movement.
 *
 * Permission mapping is deliberate: scanning stock IN is the receiving
 * capability (`manage_receiving`), scanning stock OUT is the issuing
 * capability (`manage_sales_orders`, which is what the repurposed
 * Requisitions module uses). A warehouse clerk holds both; procurement can
 * only scan in; a viewer can do neither.
 */
export async function postScanAction(input: PostScanInput): Promise<ScanResult> {
  const session = await getSession();
  if (!session) return failure('Your session has expired. Please sign in again.');

  const barcode = normaliseScan(input.barcode);
  if (!barcode) return failure('Nothing was scanned.');

  const permission: Permission = input.direction === 'in' ? 'manage_receiving' : 'manage_sales_orders';
  const permissionCheck = await checkPermission(session, permission);
  if (!permissionCheck.allowed) {
    return failure(permissionCheck.reason ?? 'You do not have permission to do that.', barcode);
  }

  const quantity = Number(input.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return failure('Quantity per scan must be a positive number.', barcode);
  }

  // Scan station (this action) intentionally still resolves legacy
  // `product.barcode` only, not per-unit ProductQrCode rows: it posts a real
  // movement on every single scan with no counting/undo step first, so
  // there's no natural place to release a consumed code if the operator
  // scans the wrong item. lookupBarcodeAction (the Overview scan/count
  // dialog, which does have that undo step via Remove 1) is where per-unit
  // codes are actually consumed - see its doc comment.
  const product = await productRepository.getByBarcode(barcode);
  if (!product) {
    return { ...failure(`No product matches barcode ${barcode}.`, barcode), notFound: true };
  }

  const warehouse = await warehouseRepository.getById(input.warehouseId);
  if (!warehouse) return failure('Pick a warehouse before scanning.', barcode);

  const existing = await stockLedgerRepository.get(product.id, warehouse.id);

  /*
    Setting unit cost is Admin-only (`manage_pricing`) — this is the actual
    security boundary the mobile-repair UI change (scan-movement.tsx) relies
    on; that component only ever renders/enables the field for a caller who
    already holds this permission, but a forged request could send a
    `unitCost` regardless of what the UI showed, so `input.unitCost` below
    is trusted ONLY once `canEditUnitCost` is confirmed here. Everyone else's
    supplied figure — if any arrived at all — is ignored outright, same
    fallback as when nothing was typed: the location's existing
    weighted-average cost, never the caller's own number.
  */
  const canEditUnitCost = await hasPermission(session, 'manage_pricing');

  let unitCost: number;
  if (input.direction === 'in') {
    const supplied = Number(input.unitCost);
    if (canEditUnitCost && Number.isFinite(supplied) && supplied > 0) {
      unitCost = supplied;
    } else if (existing && existing.weightedAverageCost > 0) {
      // No cost typed (or supplied by someone not permitted to set one) —
      // carry the location's current weighted-average cost so the receipt
      // doesn't silently value this stock at zero.
      unitCost = existing.weightedAverageCost;
    } else if (canEditUnitCost) {
      return failure(
        `${product.sku} has no stock at ${warehouse.code} yet, so there's no weighted-average cost to fall back on - enter a unit cost before scanning it in.`,
        barcode,
        { needsUnitCost: true }
      );
    } else {
      return failure(
        `${product.sku} has no stock at ${warehouse.code} yet, so there's no weighted-average cost to fall back on, and only an administrator can set one. Ask an administrator to record this receipt.`,
        barcode
      );
    }
  } else {
    // Outbound movements are valued at the ledger's current WAC; the engine
    // ignores this field for the cost calculation, but it's what makes the
    // movement row meaningful for COGS/reporting.
    unitCost = existing?.weightedAverageCost ?? 0;

    const onHand = existing?.quantityOnHand ?? 0;
    if (onHand < quantity) {
      // The engine blocks this too, but its message is built for developers
      // (raw UUIDs). Caught here so the floor sees SKUs and warehouse codes -
      // and, more importantly, the two distinct situations this covers get
      // two distinct messages rather than one generic "not enough stock"
      // line. Zero on hand almost always means "wrong warehouse selected",
      // not "genuinely out of stock" - the two need different next actions
      // from the operator, so the message says which one this is and names
      // where the stock actually sits, if it sits anywhere.
      const elsewhere = await stockElsewhere(product.id, warehouse.id);
      if (onHand === 0) {
        return failure(
          `${product.sku} has no stock at ${warehouse.code} - there's nothing here to scan out. Double-check ` +
            `${warehouse.code} is the right warehouse before scanning again. ${elsewhere}`,
          barcode
        );
      }
      return failure(
        `Only ${onHand.toLocaleString()} ${product.unitOfMeasure} of ${product.sku} on hand at ${warehouse.code} - ` +
          `scanning out ${quantity.toLocaleString()} would take it negative. Lower Qty per scan to ${onHand.toLocaleString()} ` +
          `or less, or split it across multiple scans. ${elsewhere}`,
        barcode
      );
    }
  }

  try {
    const { movement, ledger } = await stockMovementRepository.record({
      productId: product.id,
      warehouseId: warehouse.id,
      movementType: input.direction === 'in' ? 'receipt' : 'dispatch',
      quantity: input.direction === 'in' ? quantity : -quantity,
      unitCost,
      referenceType: 'scan_station',
      createdBy: session.id,
    });

    await auditLogRepository.write({
      tableName: 'stock_movements',
      recordId: movement.id,
      action: 'insert',
      changedBy: session.id,
      after: movement,
    });

    // Not revalidating /dashboard/scan itself: the station holds its own
    // client state (mode, session log, focus) and re-rendering it mid-scan
    // would fight the operator.
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/reports');
    revalidatePath('/dashboard/audit-log');

    return {
      ok: true,
      message: `${input.direction === 'in' ? 'IN' : 'OUT'} ${quantity.toLocaleString()} ${product.unitOfMeasure} · ${product.sku} @ ${warehouse.code}`,
      barcode,
      product: await buildProductView(product),
      notFound: false,
      needsUnitCost: false,
      alreadyUsed: false,
      wrongProduct: false,
      availableQrCount: 0,
      qrCodeId: null,
      posted: {
        movementId: movement.id,
        direction: input.direction,
        quantity,
        warehouseId: warehouse.id,
        warehouseCode: warehouse.code,
        unitCost,
        onHandAfter: ledger.quantityOnHand,
        wacAfter: ledger.weightedAverageCost,
      },
    };
  } catch (err) {
    return failure(err instanceof Error ? err.message : 'Could not post that scan.', barcode);
  }
}
