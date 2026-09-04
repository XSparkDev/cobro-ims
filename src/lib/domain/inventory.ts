/**
 * Domain types for Cobro IMS — Foundation + Phase 2 (Core Inventory
 * Operations). Mirrors supabase/migrations/20260815120000_foundation_and_core_inventory.sql.
 *
 * Keep this file and the migration in sync by hand for now. Once a real
 * Supabase project exists, `supabase gen types typescript` can take over
 * generation and this file becomes the seam we replace.
 */

export type UUID = string;
export type ISODateTime = string;

export interface Role {
  id: UUID;
  name: string;
  description: string | null;
  permissions: Record<string, boolean>;
  createdAt: ISODateTime;
}

export interface User {
  id: UUID;
  email: string;
  fullName: string;
  roleId: UUID;
  isActive: boolean;
  mfaEnrolled: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface Warehouse {
  id: UUID;
  code: string;
  name: string;
  address: string | null;
  isActive: boolean;
  createdAt: ISODateTime;
}

export interface ProductCategory {
  id: UUID;
  name: string;
  parentId: UUID | null;
}

export interface Product {
  id: UUID;
  sku: string;
  name: string;
  description: string | null;
  categoryId: UUID | null;
  unitOfMeasure: string;
  barcode: string | null;
  reorderPoint: number | null;
  reorderQuantity: number | null;
  /**
   * The product's own price, set on the catalogue and changed only by a role
   * holding `manage_pricing`. Deliberately NOT the same number as a stock
   * movement's `unitCost`: unit cost is what one particular delivery
   * actually cost and is what weighted-average cost is derived from, whereas
   * this is the standing price for the item. Null means no price is set yet.
   */
  unitPrice: number | null;
  isActive: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface ProductBomLine {
  id: UUID;
  parentProductId: UUID;
  componentProductId: UUID;
  quantity: number;
}

export interface Supplier {
  id: UUID;
  name: string;
  contactEmail: string | null;
  contactPhone: string | null;
  address: string | null;
  isActive: boolean;
  createdAt: ISODateTime;
}

export type PoStatus = 'draft' | 'issued' | 'partially_received' | 'received' | 'cancelled';

export interface PurchaseOrder {
  id: UUID;
  poNumber: string;
  supplierId: UUID;
  warehouseId: UUID;
  status: PoStatus;
  orderedAt: ISODateTime | null;
  expectedAt: string | null;
  createdBy: UUID;
  createdAt: ISODateTime;
}

export interface PurchaseOrderLine {
  id: UUID;
  purchaseOrderId: UUID;
  productId: UUID;
  quantityOrdered: number;
  quantityReceived: number;
  unitCost: number;
}

export type GrnStatus = 'draft' | 'posted';

export interface GoodsReceipt {
  id: UUID;
  grnNumber: string;
  purchaseOrderId: UUID;
  warehouseId: UUID;
  status: GrnStatus;
  receivedBy: UUID | null;
  receivedAt: ISODateTime | null;
  createdAt: ISODateTime;
}

export interface GoodsReceiptLine {
  id: UUID;
  goodsReceiptId: UUID;
  purchaseOrderLineId: UUID;
  productId: UUID;
  quantityReceived: number;
  unitCost: number;
}

export type TransferStatus = 'in_transit' | 'completed' | 'cancelled';

export interface InterWarehouseTransfer {
  id: UUID;
  transferNumber: string;
  fromWarehouseId: UUID;
  toWarehouseId: UUID;
  status: TransferStatus;
  initiatedBy: UUID;
  initiatedAt: ISODateTime;
  completedAt: ISODateTime | null;
}

export interface InterWarehouseTransferLine {
  id: UUID;
  transferId: UUID;
  productId: UUID;
  quantity: number;
}

export type AdjustmentStatus = 'pending_approval' | 'approved' | 'rejected';

export interface AdjustmentReasonCode {
  id: UUID;
  code: string;
  description: string;
  requiresApproval: boolean;
}

export interface StockAdjustment {
  id: UUID;
  adjustmentNumber: string;
  warehouseId: UUID;
  reasonCodeId: UUID;
  status: AdjustmentStatus;
  requestedBy: UUID;
  requestedAt: ISODateTime;
  approvedBy: UUID | null;
  approvedAt: ISODateTime | null;
}

export interface StockAdjustmentLine {
  id: UUID;
  stockAdjustmentId: UUID;
  productId: UUID;
  quantityDelta: number;
  unitCost: number;
}

/** Current on-hand snapshot per product+warehouse. Derived from stock_movements. */
export interface StockLedgerEntry {
  productId: UUID;
  warehouseId: UUID;
  quantityOnHand: number;
  quantityReserved: number;
  weightedAverageCost: number;
  updatedAt: ISODateTime;
}

export type StockMovementType =
  | 'receipt'
  | 'dispatch'
  | 'transfer_out'
  | 'transfer_in'
  | 'adjustment'
  | 'write_off';

/** Append-only. This is the audit-critical table the stock ledger is derived from. */
export interface StockMovement {
  id: UUID;
  productId: UUID;
  warehouseId: UUID;
  movementType: StockMovementType;
  quantity: number; // signed: positive = in, negative = out
  unitCost: number;
  referenceType: string | null;
  referenceId: UUID | null;
  /**
   * Free-text batch / lot / delivery-note reference captured at scan time,
   * so a movement can be traced back to the consignment it arrived on.
   * Recorded on the movement only - on-hand is still one figure per product
   * per store, not split per batch.
   */
  batchRef: string | null;
  createdBy: UUID;
  createdAt: ISODateTime;
}

export interface AuditLogEntry {
  id: UUID;
  tableName: string;
  recordId: UUID;
  action: 'insert' | 'update' | 'delete';
  changedBy: UUID | null;
  changedAt: ISODateTime;
  before: unknown;
  after: unknown;
}

/**
 * One physical label. Every row is a distinct, never-reused code — even for
 * two units of the exact same product/SKU — which is what makes "how many
 * of this product are actually labelled and ready to scan" a real, countable
 * fact rather than an assumption. `code` is the string encoded into the
 * printed QR symbol.
 *
 * Lifecycle: 'available' from the moment it's generated (batch-created by
 * generateBatch, whether an admin printed it from Product labels or an
 * operator raised a Request QR) until a scan resolves it — at that instant
 * it flips to 'used' (see scan/actions.ts). That flip IS the app's
 * duplicate-scan guard for these codes: scanning the same sticker a second
 * time finds it already 'used' and is refused, rather than silently
 * counting the same physical unit twice.
 */
export type ProductQrCodeStatus = 'available' | 'used';

export interface ProductQrCode {
  id: UUID;
  productId: UUID;
  /** The unique payload encoded in the QR symbol. Never repeats, even across two codes for the same product. */
  code: string;
  status: ProductQrCodeStatus;
  createdAt: ISODateTime;
  usedAt: ISODateTime | null;
}

/**
 * Someone asking for QR labels to be made for a product, from Overview's
 * "Request QR" button.
 *
 * This is a request, not a generation: the requester is a clerk who has run
 * out of stickers, and the person who actually generates and prints them is
 * an admin on the Product catalogue. Recording the ask as its own row is
 * what makes that handoff real - without it, "request" would just be a
 * politer word for the same generate call, and nobody would ever be told
 * which product someone needed labels for.
 *
 * `fulfilledQuantity` is recorded separately from the requested `quantity`
 * because the admin decides how many to actually make; they can differ.
 */
export type QrRequestStatus = 'pending' | 'fulfilled' | 'declined';

export interface QrCodeRequest {
  id: UUID;
  productId: UUID;
  quantity: number;
  note: string | null;
  status: QrRequestStatus;
  requestedBy: UUID;
  requestedAt: ISODateTime;
  handledBy: UUID | null;
  handledAt: ISODateTime | null;
  fulfilledQuantity: number | null;
}

/**
 * Someone asking for stock that isn't there to hold.
 *
 * The Inventory manager's Reserve button can only hold what is actually
 * free. When nothing is free it becomes "Request" instead, and this is what
 * that writes: a named quantity of a product at a store that somebody needs
 * and the shelf cannot currently supply. An admin sees the queue and either
 * gets the stock in or turns the request down.
 *
 * Deliberately NOT a reservation with a negative balance, and not a
 * requisition either: a reservation would have to lie to the ledger about
 * stock that doesn't exist, and a requisition is a heavier document with
 * its own approve/issue/dispatch lifecycle. This is the lightweight "we
 * need more of this" signal that sits before either of those.
 */
export interface StockRequest {
  id: UUID;
  productId: UUID;
  warehouseId: UUID;
  quantity: number;
  note: string | null;
  status: QrRequestStatus;
  requestedBy: UUID;
  requestedAt: ISODateTime;
  handledBy: UUID | null;
  handledAt: ISODateTime | null;
}

/**
 * A hold placed on stock by hand, from the Store table's Reserve button -
 * as opposed to the holds a confirmed requisition places automatically
 * (those live on the sales order itself; see SalesOrderRepository).
 *
 * Both kinds move the SAME `quantityReserved` figure on the ledger via
 * `adjustReserved`, so "reserved" stays one number that means one thing:
 * physically on the shelf, already promised, don't issue it to anyone else.
 * What this type adds is the answer to "promised to whom?" for holds that
 * never went through a requisition - a department, optionally a named
 * person, and a note.
 *
 * `releasedAt` rather than deletion: a released hold is history worth
 * keeping (who held what, and until when), and the ledger figure is
 * adjusted back down at the same moment it is set.
 */
export interface StockReservation {
  id: UUID;
  productId: UUID;
  warehouseId: UUID;
  quantity: number;
  /** The department the stock is promised to. Null for a hold recorded against a free-text name only. */
  customerId: UUID | null;
  /** Who it's for, as displayed: the department's name, or a person/crew typed in at reserve time. */
  reservedForName: string;
  note: string | null;
  createdBy: UUID;
  createdAt: ISODateTime;
  releasedAt: ISODateTime | null;
}

/** Convenience shape for UI: a stock ledger row joined with its product/warehouse. */
export interface StockLedgerView extends StockLedgerEntry {
  product: Product;
  warehouse: Warehouse;
  stockValue: number; // quantityOnHand * weightedAverageCost
  isBelowReorderPoint: boolean;
}

// ---------------------------------------------------------------------------
// RFQ Phase 3 — Sales, Procurement and Supplier Management
// ---------------------------------------------------------------------------

export interface Customer {
  id: UUID;
  name: string;
  contactEmail: string | null;
  contactPhone: string | null;
  address: string | null;
  isActive: boolean;
  createdAt: ISODateTime;
}

export type SalesOrderStatus = 'draft' | 'confirmed' | 'dispatched' | 'cancelled';

/**
 * Modelled as a single line per order for now (matches the interaction
 * pattern already established by GRN/transfer/adjustment quick-entry
 * flows). Multi-line orders are a natural UI extension later — nothing in
 * the shape below blocks it, `sales_order_lines` is still a proper child
 * table, this is just the current UI's scope.
 */
export interface SalesOrder {
  id: UUID;
  orderNumber: string;
  customerId: UUID;
  warehouseId: UUID;
  productId: UUID;
  quantityOrdered: number;
  unitPrice: number;
  status: SalesOrderStatus;
  createdBy: UUID;
  createdAt: ISODateTime;
  confirmedAt: ISODateTime | null;
  dispatchedAt: ISODateTime | null;
}

// ---------------------------------------------------------------------------
// RFQ Phase 4 — Invoicing & Billing
// ---------------------------------------------------------------------------

export type InvoiceStatus = 'unpaid' | 'partially_paid' | 'paid' | 'cancelled';

/**
 * The current SARS VAT rate. Not a Claude Code assumption — 15% is the
 * factual current rate. What IS an open question (BUSINESS DECISION
 * REQUIRED, see docs/ARCHITECTURE.md): whether any Cobro customers are
 * VAT-exempt (e.g. export sales) and need a 0%-rated invoice path, which
 * this model doesn't handle yet — every invoice here is standard-rated.
 */
export const VAT_RATE = 0.15;

/** One invoice per dispatched sales order (mirrors the order's single-line simplification). */
export interface Invoice {
  id: UUID;
  invoiceNumber: string;
  salesOrderId: UUID;
  customerId: UUID;
  subtotal: number; // ex-VAT, quantityOrdered * unitPrice from the sales order
  vatAmount: number;
  total: number;
  amountPaid: number;
  creditedAmount: number; // total of all credit notes issued against this invoice
  status: InvoiceStatus;
  issuedAt: ISODateTime;
  dueAt: ISODateTime; // issuedAt + payment terms (30 days, matching Cobro's own PO terms)
  createdBy: UUID;
}

export interface InvoicePayment {
  id: UUID;
  invoiceId: UUID;
  amount: number;
  paidAt: ISODateTime;
  recordedBy: UUID;
}

/**
 * Reduces what's owed on an invoice without being a payment — for returns,
 * pricing corrections, or goodwill adjustments. `outstanding` on an invoice
 * is always `total - amountPaid - creditedAmount`; status flips to 'paid'
 * once that reaches zero the same way a payment would close it out.
 */
export interface CreditNote {
  id: UUID;
  creditNoteNumber: string;
  invoiceId: UUID;
  amount: number;
  reason: string;
  issuedAt: ISODateTime;
  issuedBy: UUID;
}
