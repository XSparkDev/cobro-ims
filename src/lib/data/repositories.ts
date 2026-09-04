/**
 * Repository interfaces — the seam between domain/business logic and the
 * data source. Everything above this line (services, UI) must depend only
 * on these interfaces, never on how data is actually fetched.
 *
 * Today: `src/lib/data/mock` implements these against in-memory seed data.
 * Later: a `src/lib/data/supabase` implementation swaps in without any
 * caller changing, driven by `src/lib/data/index.ts`'s DATA_SOURCE switch.
 */

import type {
  AdjustmentReasonCode,
  AdjustmentStatus,
  AuditLogEntry,
  CreditNote,
  Customer,
  GoodsReceipt,
  InterWarehouseTransfer,
  Invoice,
  InvoicePayment,
  PoStatus,
  Product,
  ProductBomLine,
  ProductQrCode,
  QrCodeRequest,
  QrRequestStatus,
  PurchaseOrder,
  PurchaseOrderLine,
  Role,
  SalesOrder,
  SalesOrderStatus,
  StockAdjustment,
  StockLedgerEntry,
  StockMovement,
  StockMovementType,
  StockRequest,
  StockReservation,
  Supplier,
  TransferStatus,
  User,
  Warehouse,
} from '@/lib/domain/inventory';

export interface WarehouseRepository {
  list(): Promise<Warehouse[]>;
  getById(id: string): Promise<Warehouse | null>;
}

export interface RoleRepository {
  list(): Promise<Role[]>;
  getById(id: string): Promise<Role | null>;
}

export interface WriteAuditEntryInput {
  tableName: string;
  recordId: string;
  action: 'insert' | 'update' | 'delete';
  changedBy: string | null;
  before?: unknown;
  after?: unknown;
}

/**
 * Append-only by construction: this interface has no update/delete method,
 * only `write` and `list`. The real Postgres immutability requirement (RFQ:
 * "No record in the audit log may be deleted or modified — enforced at the
 * database level") still needs the DB-level trigger in the migration when a
 * live project exists — this mock can't enforce anything a caller with
 * direct state access chooses to ignore, but no caller here is given any
 * way to mutate or remove an entry once written.
 */
export interface AuditLogRepository {
  write(input: WriteAuditEntryInput): Promise<AuditLogEntry>;
  list(limit?: number): Promise<AuditLogEntry[]>;
}

export interface CreateProductInput {
  sku: string;
  name: string;
  unitOfMeasure: string;
  barcode?: string | null;
  reorderPoint?: number | null;
  reorderQuantity?: number | null;
  unitPrice?: number | null;
}

export interface AddBomLineInput {
  parentProductId: string;
  componentProductId: string;
  quantity: number;
}

export interface ProductRepository {
  list(): Promise<Product[]>;
  getById(id: string): Promise<Product | null>;
  getBySku(sku: string): Promise<Product | null>;
  /** Barcode/QR lookup — RFQ Phase 5. Matches on the exact barcode value scanned. */
  getByBarcode(barcode: string): Promise<Product | null>;
  create(input: CreateProductInput): Promise<Product>;
  /**
   * Changes a product's standing price. Separate from `create` because it is
   * separately permissioned - only `manage_pricing` may call it - and it is
   * the one product field that changes on its own schedule.
   */
  setUnitPrice(productId: string, unitPrice: number | null): Promise<Product>;
  /**
   * Flat parent -> component BOM only — the schema/migration's committed
   * shape. Whether Cobro needs nested/multi-level BOM (e.g. a palletised
   * product built from sub-assemblies) is still a BUSINESS DECISION
   * REQUIRED item (docs/ARCHITECTURE.md §5.3); this isn't blocked on that
   * decision, it's the flat model the schema already settled on.
   */
  listBom(parentProductId: string): Promise<ProductBomLine[]>;
  addBomLine(input: AddBomLineInput): Promise<ProductBomLine>;
  removeBomLine(lineId: string): Promise<void>;
}

/**
 * One row per printed/requested label, never per product-type — see the
 * doc comment on `ProductQrCode` in domain/inventory.ts for why. `code` is
 * unique across every row this repository has ever created, enforced at
 * generation time (see `generateBatch`), not just assumed.
 */
export interface QrCodeRepository {
  /** Every code ever generated for a product, most recent first. */
  listByProduct(productId: string): Promise<ProductQrCode[]>;
  /** How many of that product's codes are still unscanned — the number Overview and the catalogue show. */
  countAvailable(productId: string): Promise<number>;
  /** Resolves a scanned/typed code back to its row, whatever its status. Null if the code was never generated here. */
  getByCode(code: string): Promise<ProductQrCode | null>;
  /**
   * Creates `quantity` brand-new, individually unique rows for one product.
   * Generation-time uniqueness (a fresh serial per row, checked against
   * every code this repository already holds) IS the enforcement — not a
   * side effect of it being unlikely to collide.
   */
  generateBatch(productId: string, quantity: number): Promise<ProductQrCode[]>;
  /** Flips one code to 'used' - the duplicate-scan guard. Throws if it's already used or doesn't exist. */
  markUsed(code: string): Promise<ProductQrCode>;
  /** Flips a code back to 'available' - used when an over-scanned count is corrected via Remove 1. */
  markAvailable(code: string): Promise<ProductQrCode>;
}

export interface CreateQrRequestInput {
  productId: string;
  quantity: number;
  note: string | null;
  requestedBy: string;
}

/**
 * The queue between "I need labels" and "here are your labels" - see
 * `QrCodeRequest` in domain/inventory.ts. Deliberately separate from
 * QrCodeRepository: asking for codes and minting them are different acts by
 * different people, and collapsing them would lose the only record of who
 * needed what.
 */
export interface QrRequestRepository {
  /** Newest first. `status` filters; omit for everything. */
  list(status?: QrRequestStatus): Promise<QrCodeRequest[]>;
  create(input: CreateQrRequestInput): Promise<QrCodeRequest>;
  /** Marks a request done and records how many were actually made. */
  fulfill(requestId: string, handledBy: string, fulfilledQuantity: number): Promise<QrCodeRequest>;
  decline(requestId: string, handledBy: string): Promise<QrCodeRequest>;
}

export interface CreateStockRequestInput {
  productId: string;
  warehouseId: string;
  quantity: number;
  note: string | null;
  requestedBy: string;
}

/**
 * "We need stock that isn't here" - see `StockRequest` in
 * domain/inventory.ts. Same queue shape as QrRequestRepository, and
 * separate from it for the same reason: they are answered by different
 * actions (print labels vs get stock in).
 */
export interface StockRequestRepository {
  list(status?: QrRequestStatus): Promise<StockRequest[]>;
  create(input: CreateStockRequestInput): Promise<StockRequest>;
  resolve(requestId: string, handledBy: string, status: 'fulfilled' | 'declined'): Promise<StockRequest>;
}

export interface StockLedgerRepository {
  listAll(): Promise<StockLedgerEntry[]>;
  listByWarehouse(warehouseId: string): Promise<StockLedgerEntry[]>;
  get(productId: string, warehouseId: string): Promise<StockLedgerEntry | null>;
  /**
   * Adjusts quantity_reserved directly — this is a ledger-state change, not
   * a stock movement (it doesn't affect quantity_on_hand or WAC), which is
   * why it lives here rather than going through applyMovement. Positive
   * delta reserves more; negative releases. Throws if it would take
   * reserved above on-hand or below zero.
   */
  adjustReserved(productId: string, warehouseId: string, delta: number): Promise<StockLedgerEntry>;
}

export interface CreateReservationInput {
  productId: string;
  warehouseId: string;
  quantity: number;
  customerId: string | null;
  reservedForName: string;
  note: string | null;
  createdBy: string;
}

/**
 * Manual stock holds - see `StockReservation` in domain/inventory.ts.
 *
 * `create` and `release` each move the ledger's `quantityReserved` in the
 * same call that writes the row, so the two can't drift: there is no state
 * in which a hold exists but the ledger doesn't know about it. That also
 * means `create` inherits `adjustReserved`'s guard and throws rather than
 * over-reserving stock that isn't there.
 */
export interface ReservationRepository {
  /** Open (unreleased) holds for one product+warehouse, newest first. */
  listOpen(productId: string, warehouseId: string): Promise<StockReservation[]>;
  create(input: CreateReservationInput): Promise<StockReservation>;
  release(reservationId: string): Promise<StockReservation>;
}

export interface RecordMovementInput {
  productId: string;
  warehouseId: string;
  movementType: StockMovementType;
  quantity: number; // signed
  unitCost: number;
  referenceType?: string;
  referenceId?: string;
  /** Batch / lot / delivery-note reference, recorded on the movement. */
  batchRef?: string | null;
  createdBy: string;
}

export interface StockMovementRepository {
  listByProduct(productId: string, warehouseId?: string): Promise<StockMovement[]>;
  listRecent(limit?: number): Promise<StockMovement[]>;
  /**
   * Records a movement AND updates the derived stock_ledger snapshot
   * (quantity + weighted-average cost) atomically. This is the one write
   * path every stock-affecting workflow (GRN, dispatch, transfer,
   * adjustment) must go through — see src/lib/services/inventory-engine.ts.
   */
  record(input: RecordMovementInput): Promise<{ movement: StockMovement; ledger: StockLedgerEntry }>;
}

export interface CreateSupplierInput {
  name: string;
  contactEmail?: string | null;
  contactPhone?: string | null;
  address?: string | null;
}

export interface SupplierRepository {
  list(): Promise<Supplier[]>;
  create(input: CreateSupplierInput): Promise<Supplier>;
}

export interface CreateCustomerInput {
  name: string;
  contactEmail?: string | null;
  contactPhone?: string | null;
  address?: string | null;
}

export interface CustomerRepository {
  list(): Promise<Customer[]>;
  create(input: CreateCustomerInput): Promise<Customer>;
}

export interface QuickReceiveInput {
  supplierId: string;
  warehouseId: string;
  productId: string;
  quantity: number;
  unitCost: number;
  receivedBy: string;
}

/**
 * GRN receiving. `quickReceive` creates the PO + PO line + GRN + GRN line in
 * one step and immediately posts the stock movement, for the legitimate
 * ad-hoc case (no formal PO was ever raised). `receiveAgainstPurchaseOrder`
 * on PurchaseOrderRepository below is the other path — receiving against an
 * already-issued PO, with partial-receipt support.
 */
export interface ReceivingRepository {
  listRecentReceipts(limit?: number): Promise<GoodsReceipt[]>;
  quickReceive(input: QuickReceiveInput): Promise<{ purchaseOrder: PurchaseOrder; goodsReceipt: GoodsReceipt }>;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  warehouseId: string;
  productId: string;
  quantity: number;
  unitCost: number;
  createdBy: string;
}

/** A PurchaseOrder joined with its (single, see domain comment) line, for list/detail views. */
export interface PurchaseOrderWithLine extends PurchaseOrder {
  line: PurchaseOrderLine;
}

/**
 * Full PO lifecycle: draft (editable, nothing posted) -> issue (sent to
 * supplier, locks the line) -> receive one or more times against it
 * (partial receipts supported; each posts a GRN + a 'receipt' stock
 * movement at the PO's quoted unit cost) until quantity_received reaches
 * quantity_ordered, at which point status becomes 'received'.
 */
export interface PurchaseOrderRepository {
  list(): Promise<PurchaseOrderWithLine[]>;
  create(input: CreatePurchaseOrderInput): Promise<PurchaseOrderWithLine>;
  issue(poId: string): Promise<PurchaseOrderWithLine>;
  receive(
    poId: string,
    quantity: number,
    receivedBy: string
  ): Promise<{ purchaseOrder: PurchaseOrderWithLine; goodsReceipt: GoodsReceipt }>;
  getStatus(poId: string): Promise<PoStatus | null>;
}

export interface InitiateTransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  productId: string;
  quantity: number;
  initiatedBy: string;
}

export interface TransferRepository {
  list(): Promise<InterWarehouseTransfer[]>;
  /** Posts the transfer_out movement at the source warehouse immediately; ledger cost carried is the source's current WAC. */
  initiate(input: InitiateTransferInput): Promise<InterWarehouseTransfer>;
  /** Posts the transfer_in movement at the destination, closing out an in-transit transfer. */
  complete(transferId: string, completedBy: string): Promise<InterWarehouseTransfer>;
  getStatus(transferId: string): Promise<TransferStatus | null>;
}

export interface AdjustmentReasonRepository {
  list(): Promise<AdjustmentReasonCode[]>;
}

export interface RequestAdjustmentInput {
  warehouseId: string;
  reasonCodeId: string;
  productId: string;
  quantityDelta: number; // signed: +found / -missing
  unitCost: number;
  requestedBy: string;
}

export interface StockAdjustmentRepository {
  list(): Promise<StockAdjustment[]>;
  request(input: RequestAdjustmentInput): Promise<StockAdjustment>;
  /** Approving posts the stock movement (adjustment or write_off, by sign); rejecting never touches the ledger. */
  decide(adjustmentId: string, decision: Exclude<AdjustmentStatus, 'pending_approval'>, decidedBy: string): Promise<StockAdjustment>;
}

export interface CreateSalesOrderInput {
  customerId: string;
  warehouseId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  createdBy: string;
}

/**
 * Order flow: draft (nothing reserved yet) -> confirm (reserves stock,
 * quantity_reserved only, no movement) -> dispatch (posts the 'dispatch'
 * stock_movements row and releases the matching reservation) or cancel from
 * draft/confirmed (releases any reservation, posts nothing).
 */
export interface SalesOrderRepository {
  list(): Promise<SalesOrder[]>;
  create(input: CreateSalesOrderInput): Promise<SalesOrder>;
  confirm(orderId: string): Promise<SalesOrder>;
  dispatch(orderId: string, dispatchedBy: string): Promise<SalesOrder>;
  cancel(orderId: string): Promise<SalesOrder>;
  getStatus(orderId: string): Promise<SalesOrderStatus | null>;
}

/**
 * One invoice per dispatched sales order. `generateFromSalesOrder` computes
 * subtotal/VAT/total from the order's quantity*unitPrice and the current
 * VAT_RATE (src/lib/domain/inventory.ts), and sets a 30-day due date —
 * matching Cobro's own payment terms as vendor to Productivity SA. Throws if
 * the order isn't dispatched yet or already has an invoice.
 */
export interface InvoiceRepository {
  list(): Promise<Invoice[]>;
  getBySalesOrderId(salesOrderId: string): Promise<Invoice | null>;
  generateFromSalesOrder(salesOrderId: string, createdBy: string): Promise<Invoice>;
  /** Partial payments supported — status becomes 'partially_paid' or 'paid' depending on the running total. */
  recordPayment(invoiceId: string, amount: number, recordedBy: string): Promise<{ invoice: Invoice; payment: InvoicePayment }>;
  listPayments(invoiceId: string): Promise<InvoicePayment[]>;
  /**
   * Reduces what's owed without being a payment. Outstanding is always
   * total - amountPaid - creditedAmount; status flips to 'paid' the same
   * way a payment closing the balance out would.
   */
  issueCreditNote(invoiceId: string, amount: number, reason: string, issuedBy: string): Promise<{ invoice: Invoice; creditNote: CreditNote }>;
  listCreditNotes(invoiceId: string): Promise<CreditNote[]>;
}

/**
 * App-wide settings. Currently just one flag, but it is a repository rather
 * than a constant because it is operator-controlled state that has to
 * survive alongside the rest of the data and will move to Supabase with it.
 */
export interface AppSettings {
  /**
   * When false, roles without `manage_pricing` see no money anywhere -
   * prices, unit costs, weighted-average cost and stock values are all
   * withheld. Admin always sees them regardless.
   */
  showCostsToAllRoles: boolean;
}

export interface SettingsRepository {
  get(): Promise<AppSettings>;
  setShowCostsToAllRoles(visible: boolean): Promise<AppSettings>;
}

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  getById(id: string): Promise<User | null>;
  list(): Promise<User[]>;
  /** RFQ Phase 6: 2FA enrollment status for privileged users. Mock — no real TOTP/authenticator, just the flag a real flow would set. */
  setMfaEnrolled(userId: string, enrolled: boolean): Promise<User>;
}
