'use server';

/**
 * Backs the Store table's "Reserve" button - putting a hold on stock by
 * hand, without raising a requisition for it.
 *
 * Reserving is a real ledger change (it moves `quantityReserved`), so it is
 * permissioned like one: `manage_sales_orders` is the capability that
 * already governs promising stock to someone in this app - it's what
 * approving a requisition needs - and holding stock by hand is the same
 * decision made directly rather than through a requisition.
 */

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import {
  auditLogRepository,
  productRepository,
  reservationRepository,
  stockLedgerRepository,
  stockRequestRepository,
  userRepository,
  warehouseRepository,
} from '@/lib/data';
import { checkPermission, hasPermission } from '@/lib/permissions';

export interface ReserveContext {
  ok: boolean;
  message: string | null;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  warehouseCode: string;
  /** Spelled out ("Durban Factory") for the dialog's Location line - a code alone doesn't place it. */
  warehouseName: string;
  quantityOnHand: number;
  quantityReserved: number;
  /** On hand minus everything already held - the real ceiling for a new hold. */
  availableToReserve: number;
  /**
   * The signed-in user's own name. The "who is it for" picker is gone from
   * both viewports (see reserve-cell.tsx): a hold is recorded against
   * whoever placed it, which is who is standing at the shelf putting stock
   * aside. The name still has to come from the server - the client has no
   * business asserting who it is.
   */
  currentUserName: string;
  /** False when the caller may look but not reserve; the dialog explains rather than failing on submit. */
  canReserve: boolean;
}

function emptyContext(message: string): ReserveContext {
  return {
    ok: false,
    message,
    productSku: '',
    productName: '',
    unitOfMeasure: '',
    warehouseCode: '',
    warehouseName: '',
    quantityOnHand: 0,
    quantityReserved: 0,
    availableToReserve: 0,
    currentUserName: '',
    canReserve: false,
  };
}

/**
 * Everything the Reserve dialog needs to ask a sensible question: what's
 * actually available to hold right now, and in what unit. Fetched when the
 * dialog opens rather than passed down with every table row, because it's
 * only ever needed for the one row someone clicked.
 */
export async function getReserveContextAction(productId: string, warehouseId: string): Promise<ReserveContext> {
  const session = await getSession();
  if (!session) return emptyContext('Your session has expired. Please sign in again.');

  const [product, warehouse, ledger, permission] = await Promise.all([
    productRepository.getById(productId),
    warehouseRepository.getById(warehouseId),
    stockLedgerRepository.get(productId, warehouseId),
    checkPermission(session, 'manage_sales_orders'),
  ]);

  if (!product) return emptyContext('That product could not be found.');
  if (!warehouse) return emptyContext('That warehouse could not be found.');
  if (!ledger) return emptyContext('There is no stock of this product at this store to reserve.');

  return {
    ok: true,
    message: null,
    productSku: product.sku,
    productName: product.name,
    unitOfMeasure: product.unitOfMeasure,
    warehouseCode: warehouse.code,
    warehouseName: warehouse.name,
    quantityOnHand: ledger.quantityOnHand,
    quantityReserved: ledger.quantityReserved,
    availableToReserve: Math.max(0, ledger.quantityOnHand - ledger.quantityReserved),
    currentUserName: session.fullName,
    canReserve: permission.allowed,
  };
}

export interface ReserveResult {
  ok: boolean;
  message: string;
}

export async function reserveStockAction(input: {
  productId: string;
  warehouseId: string;
  quantity: number;
  customerId: string | null;
  reservedForName: string;
  note: string | null;
}): Promise<ReserveResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };

  const permission = await checkPermission(session, 'manage_sales_orders');
  if (!permission.allowed) {
    return { ok: false, message: permission.reason ?? 'You do not have permission to reserve stock.' };
  }

  const quantity = Number(input.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, message: 'Reserve a quantity greater than zero.' };
  }

  const reservedForName = input.reservedForName.trim();
  if (!reservedForName) {
    return { ok: false, message: 'Say who the stock is being held for.' };
  }

  const [product, warehouse] = await Promise.all([
    productRepository.getById(input.productId),
    warehouseRepository.getById(input.warehouseId),
  ]);
  if (!product) return { ok: false, message: 'That product could not be found.' };
  if (!warehouse) return { ok: false, message: 'That warehouse could not be found.' };

  try {
    // The repository moves the ledger first and throws if there isn't
    // enough unreserved stock, so no separate pre-check here would add
    // anything except a race between the check and the write.
    const reservation = await reservationRepository.create({
      productId: input.productId,
      warehouseId: input.warehouseId,
      quantity,
      customerId: input.customerId,
      reservedForName,
      note: input.note?.trim() ? input.note.trim() : null,
      createdBy: session.id,
    });

    await auditLogRepository.write({
      tableName: 'stock_reservations',
      recordId: reservation.id,
      action: 'insert',
      changedBy: session.id,
      after: reservation,
    });

    revalidatePath('/dashboard');
    return {
      ok: true,
      message: `Reserved ${quantity.toLocaleString()} ${product.unitOfMeasure} of ${product.sku} at ${warehouse.code} for ${reservedForName}.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not reserve that stock.' };
  }
}

/** Undoes one manual hold, putting the stock back into general availability. */
export async function releaseReservationAction(reservationId: string): Promise<ReserveResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };

  const permission = await checkPermission(session, 'manage_sales_orders');
  if (!permission.allowed) {
    return { ok: false, message: permission.reason ?? 'You do not have permission to release reserved stock.' };
  }

  try {
    const reservation = await reservationRepository.release(reservationId);
    await auditLogRepository.write({
      tableName: 'stock_reservations',
      recordId: reservation.id,
      action: 'update',
      changedBy: session.id,
      after: reservation,
    });
    revalidatePath('/dashboard');
    return { ok: true, message: `Released ${reservation.quantity.toLocaleString()} held for ${reservation.reservedForName}.` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not release that reservation.' };
  }
}

/**
 * "Request" - the Reserve button's other half.
 *
 * When nothing is free to hold, holding is not the action available; asking
 * for more is. This writes that ask (see `StockRequest` in
 * domain/inventory.ts) and touches the ledger not at all, which is the
 * point: there is no stock to move yet.
 *
 * Unpermissioned beyond being signed in, deliberately. Reserving changes
 * the ledger and is gated on `manage_sales_orders`; asking for stock
 * changes nothing and is exactly the thing a clerk who has just found an
 * empty shelf needs to be able to do without finding someone first.
 */
export async function requestStockAction(input: {
  productId: string;
  warehouseId: string;
  quantity: number;
  note: string | null;
}): Promise<ReserveResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };

  const quantity = Number(input.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, message: 'Enter how many you need.' };
  }

  const [product, warehouse] = await Promise.all([
    productRepository.getById(input.productId),
    warehouseRepository.getById(input.warehouseId),
  ]);
  if (!product) return { ok: false, message: 'That product could not be found.' };
  if (!warehouse) return { ok: false, message: 'That store could not be found.' };

  try {
    const request = await stockRequestRepository.create({
      productId: input.productId,
      warehouseId: input.warehouseId,
      quantity,
      note: input.note?.trim() ? input.note.trim() : null,
      requestedBy: session.id,
    });
    await auditLogRepository.write({
      tableName: 'stock_requests',
      recordId: request.id,
      action: 'insert',
      changedBy: session.id,
      after: request,
    });
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/products');
    return {
      ok: true,
      message: `Requested ${quantity.toLocaleString()} ${product.unitOfMeasure} of ${product.sku} for ${warehouse.code}.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not send that request.' };
  }
}

export interface StockRequestView {
  id: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  warehouseCode: string;
  quantity: number;
  note: string | null;
  requestedByName: string;
  requestedAt: string;
}

/** The pending stock-request queue an admin sees on Product catalogue. */
export async function listPendingStockRequestsAction(): Promise<StockRequestView[]> {
  const session = await getSession();
  if (!session) return [];
  if (!(await hasPermission(session, 'manage_catalogue'))) return [];

  const [requests, products, warehouses, users] = await Promise.all([
    stockRequestRepository.list('pending'),
    productRepository.list(),
    warehouseRepository.list(),
    userRepository.list(),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));
  const userById = new Map(users.map((u) => [u.id, u]));

  return requests.map((r) => ({
    id: r.id,
    productSku: productById.get(r.productId)?.sku ?? 'Unknown SKU',
    productName: productById.get(r.productId)?.name ?? 'Unknown product',
    unitOfMeasure: productById.get(r.productId)?.unitOfMeasure ?? '',
    warehouseCode: warehouseById.get(r.warehouseId)?.code ?? '',
    quantity: r.quantity,
    note: r.note,
    requestedByName: userById.get(r.requestedBy)?.fullName ?? 'Unknown user',
    requestedAt: r.requestedAt,
  }));
}

export async function resolveStockRequestAction(
  requestId: string,
  status: 'fulfilled' | 'declined'
): Promise<ReserveResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };
  if (!(await hasPermission(session, 'manage_catalogue'))) {
    return { ok: false, message: 'Your role cannot handle stock requests.' };
  }
  try {
    const request = await stockRequestRepository.resolve(requestId, session.id, status);
    await auditLogRepository.write({
      tableName: 'stock_requests',
      recordId: request.id,
      action: 'update',
      changedBy: session.id,
      after: request,
    });
    revalidatePath('/dashboard/products');
    return { ok: true, message: status === 'fulfilled' ? 'Marked as sorted.' : 'Request declined.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not update that request.' };
  }
}
