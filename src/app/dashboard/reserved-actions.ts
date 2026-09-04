'use server';

/**
 * Backs the click-through on the Store ledger's "Reserved" column.
 *
 * Reserved stock is physically present but already promised to an approved
 * requisition, so "120 reserved" on its own raises the obvious question the
 * number can't answer: promised to whom, and for what? This resolves that
 * back to the actual requisitions holding it.
 *
 * One honest caveat this deliberately surfaces rather than hides: the demo
 * dataset seeds opening reserved balances directly onto the ledger without
 * any originating requisition (see src/lib/data/mock/seed.ts), so a seeded
 * row genuinely has nothing to link to. Rather than showing an empty panel
 * that reads like a bug, the result reports the unattributed remainder
 * explicitly.
 */

import { getSession } from '@/lib/auth';
import {
  customerRepository,
  productRepository,
  reservationRepository,
  salesOrderRepository,
  userRepository,
  warehouseRepository,
} from '@/lib/data';

export interface ReservationHolder {
  /** The requisition number, or "Manual hold" for a hold placed from the Store table's Reserve button. */
  orderNumber: string;
  departmentName: string;
  quantity: number;
  requestedByName: string;
  status: string;
  createdAt: string;
  confirmedAt: string | null;
  /**
   * Distinguishes the two kinds of hold that share the ledger's one
   * `quantityReserved` figure: a confirmed requisition, or a manual
   * reservation. Only manual ones can be released from this panel -
   * a requisition's hold is released by dispatching or cancelling it,
   * which is the Requisitions page's job, not this panel's.
   */
  kind: 'requisition' | 'manual';
  /** Set only for manual holds - what releaseReservationAction needs. */
  reservationId: string | null;
  note: string | null;
}

export interface ReservationDetail {
  ok: boolean;
  message: string | null;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  warehouseCode: string;
  warehouseName: string;
  /** The ledger's own reserved figure - the number the user clicked on. */
  totalReserved: number;
  holders: ReservationHolder[];
  /** Sum of `holders` quantities; may be less than totalReserved for seeded rows. */
  attributed: number;
  /** totalReserved - attributed. Opening-balance reserved with no requisition behind it. */
  unattributed: number;
}

function empty(message: string): ReservationDetail {
  return {
    ok: false,
    message,
    productSku: '',
    productName: '',
    unitOfMeasure: '',
    warehouseCode: '',
    warehouseName: '',
    totalReserved: 0,
    holders: [],
    attributed: 0,
    unattributed: 0,
  };
}

export async function getReservationDetailAction(
  productId: string,
  warehouseId: string,
  totalReserved: number
): Promise<ReservationDetail> {
  const session = await getSession();
  if (!session) return empty('Your session has expired. Please sign in again.');

  const [product, warehouse, orders, customers, users, manualHolds] = await Promise.all([
    productRepository.getById(productId),
    warehouseRepository.getById(warehouseId),
    salesOrderRepository.list(),
    customerRepository.list(),
    userRepository.list(),
    reservationRepository.listOpen(productId, warehouseId),
  ]);

  if (!product) return empty('That product could not be found.');
  if (!warehouse) return empty('That warehouse could not be found.');

  const customerById = new Map(customers.map((c) => [c.id, c]));
  const userById = new Map(users.map((u) => [u.id, u]));

  // 'confirmed' is the only status that holds a reservation: draft reserves
  // nothing, and dispatched/cancelled have already released it (see the
  // order-flow note on SalesOrderRepository).
  const requisitionHolders: ReservationHolder[] = orders
    .filter(
      (o) =>
        o.productId === productId &&
        o.warehouseId === warehouseId &&
        o.status === 'confirmed'
    )
    .map((o) => ({
      orderNumber: o.orderNumber,
      departmentName: customerById.get(o.customerId)?.name ?? 'Unknown department',
      quantity: o.quantityOrdered,
      requestedByName: userById.get(o.createdBy)?.fullName ?? 'Unknown user',
      status: o.status,
      createdAt: o.createdAt,
      confirmedAt: o.confirmedAt,
      kind: 'requisition' as const,
      reservationId: null,
      note: null,
    }));

  // Manual holds sit in the same list as requisition holds rather than a
  // separate section: from the floor's point of view they answer the same
  // question ("who is this promised to?"), and splitting them would mean
  // reading two lists to work out whether any one department's stock is
  // spoken for twice.
  const manualHolders: ReservationHolder[] = manualHolds.map((r) => ({
    orderNumber: 'Manual hold',
    departmentName: r.reservedForName,
    quantity: r.quantity,
    requestedByName: userById.get(r.createdBy)?.fullName ?? 'Unknown user',
    status: 'reserved',
    createdAt: r.createdAt,
    confirmedAt: r.createdAt,
    kind: 'manual' as const,
    reservationId: r.id,
    note: r.note,
  }));

  const holders = [...requisitionHolders, ...manualHolders].sort((a, b) => b.quantity - a.quantity);

  const attributed = holders.reduce((sum, h) => sum + h.quantity, 0);

  return {
    ok: true,
    message: null,
    productSku: product.sku,
    productName: product.name,
    unitOfMeasure: product.unitOfMeasure,
    warehouseCode: warehouse.code,
    warehouseName: warehouse.name,
    totalReserved,
    holders,
    attributed,
    // Clamped at zero: a negative would only mean the ledger and the orders
    // have drifted apart, which is not something to render as a quantity.
    unattributed: Math.max(0, totalReserved - attributed),
  };
}
