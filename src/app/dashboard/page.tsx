import { productRepository, qrCodeRepository, stockLedgerRepository, warehouseRepository } from '@/lib/data';
import { getSession } from '@/lib/auth';
import { canSeeCosts } from '@/lib/costs';
import { hasPermission } from '@/lib/permissions';
import { HIDDEN_COST } from '@/lib/ui/cost-display';
import { stockValue } from '@/lib/services/inventory-engine';
import { RecordMovementForm } from '@/app/dashboard/record-movement-form';
import { ReservedCell } from '@/app/dashboard/reserved-cell';
import { ReserveCell } from '@/app/dashboard/reserve-cell';
import { QrViewCell } from '@/app/dashboard/qr-view-cell';
import type { StockLedgerView } from '@/lib/domain/inventory';

export default async function DashboardOverviewPage() {
  const [products, warehouses, ledgerEntries, session] = await Promise.all([
    productRepository.list(),
    warehouseRepository.list(),
    stockLedgerRepository.listAll(),
    getSession(),
  ]);
  const showCosts = await canSeeCosts(session);
  const canManageCatalogue = session ? await hasPermission(session, 'manage_catalogue') : false;
  // Unit cost: Admin-only, same permission PriceCell already gates the
  // catalogue's own price editor behind. Threaded down to RecordMovementForm
  // -> ScanMovement so the counting panel's Unit cost field can decide
  // whether to render editable, read-only, or (on mobile) not at all - see
  // the doc comment on that field in scan-movement.tsx.
  const canEditUnitCost = session ? await hasPermission(session, 'manage_pricing') : false;
  // Initial values only - RecordMovementForm keeps its own copy in state and
  // adjusts it locally the instant Request QR (or a scan) changes it, rather
  // than round-tripping back to the server for a number it already knows.
  const qrCountEntries = await Promise.all(
    products.map(async (p) => [p.id, await qrCodeRepository.countAvailable(p.id)] as const)
  );
  const qrCounts = Object.fromEntries(qrCountEntries);

  const productById = new Map(products.map((p) => [p.id, p]));
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));

  const ledgerView: StockLedgerView[] = ledgerEntries
    .map((entry) => {
      const product = productById.get(entry.productId);
      const warehouse = warehouseById.get(entry.warehouseId);
      if (!product || !warehouse) return null;
      return {
        ...entry,
        product,
        warehouse,
        stockValue: stockValue(entry),
        isBelowReorderPoint:
          product.reorderPoint != null && entry.quantityOnHand < product.reorderPoint,
      };
    })
    .filter((v): v is StockLedgerView => v !== null)
    .sort((a, b) => a.product.name.localeCompare(b.product.name));

  const totalStockValue = ledgerView.reduce((sum, row) => sum + row.stockValue, 0);
  const lowStockCount = ledgerView.filter((row) => row.isBelowReorderPoint).length;

  return (
    <div className="flex flex-col gap-6">
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatTile label="SKUs tracked" value={products.length.toLocaleString()} />
        <StatTile
          label="Stock on hand (value)"
          value={
            showCosts
              ? `R ${totalStockValue.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : HIDDEN_COST
          }
        />
        <StatTile
          label="Below reorder point"
          value={lowStockCount.toString()}
          tone={lowStockCount > 0 ? 'warning' : 'default'}
        />
      </section>

      <RecordMovementForm
        products={products}
        warehouses={warehouses}
        qrCounts={qrCounts}
        canManageCatalogue={canManageCatalogue}
        canEditUnitCost={canEditUnitCost}
      />

      <section className="rounded-2xl border border-accent/[0.14] bg-surface">
        <div className="border-b border-accent/[0.14] px-5 py-4">
          <h2 className="font-display text-[1.05rem] font-medium text-text">Inventory manager</h2>
          <p className="text-[0.83rem] text-text-muted">
            What is on the shelf right now, by location, at weighted-average cost. Reserve holds
            stock for a department or person; tap a Reserved figure to see everyone holding it.
            QR shows that product&apos;s spare codes, big enough to scan straight off this screen with a
            phone.
          </p>
        </div>
        {/*
          Phones get cards, not the table.

          The table is 860px wide at minimum - it has to be, with eight
          columns - and inside a 341px scroller on a phone that put Reserve
          at x=393 and QR at x=603: both off-screen, reachable only by
          horizontally scrolling a table nested inside a vertically
          scrolling page. They weren't disabled, they were unreachable,
          which is worse because nothing about them looks wrong.

          Done with a CSS breakpoint rather than the useIsMobile hook
          because this is a server component and the two layouts are the
          same data - there is nothing to decide at runtime, and a hook
          would mean shipping the page as a client component to answer a
          question CSS already answers. 992px matches both the sidebar
          drawer and useIsMobile, so every "is this a small screen?"
          decision in the app flips at one width.
        */}
        <ul className="flex flex-col gap-3 p-4 min-[992px]:hidden">
          {ledgerView.map((row) => (
            <li
              key={`${row.productId}::${row.warehouseId}`}
              className="rounded-xl border border-accent/[0.14] bg-surface-2 p-4"
            >
              <div className="text-[0.92rem] font-semibold text-text">{row.product.name}</div>
              <div className="font-mono-brand text-[0.72rem] text-text-faint">{row.product.sku}</div>

              {/*
                Mobile only: "On hand" moved into the LEFT column, same one
                the Reserve button (in the grid below) sits in - so the
                figure a Reserve tap acts on lines up directly above the
                button, instead of sitting over Scan to use on the right.
                Desktop's table is untouched; its own column order is a
                separate concern.
              */}
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[0.82rem]">
                <div>
                  <dt className="text-[0.68rem] font-semibold uppercase tracking-wide text-text-faint">On hand</dt>
                  <dd className="tabular-nums text-text">
                    {row.quantityOnHand.toLocaleString()} {row.product.unitOfMeasure}
                    {row.isBelowReorderPoint && (
                      <span className="ml-2 rounded-full bg-danger/15 px-2 py-0.5 text-[0.66rem] font-semibold text-danger-text">
                        Low
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[0.68rem] font-semibold uppercase tracking-wide text-text-faint">Store</dt>
                  <dd className="text-text-muted">{row.warehouse.code}</dd>
                </div>
                <div>
                  <dt className="text-[0.68rem] font-semibold uppercase tracking-wide text-text-faint">Reserved</dt>
                  <dd className="tabular-nums">
                    <ReservedCell
                      productId={row.productId}
                      warehouseId={row.warehouseId}
                      quantityReserved={row.quantityReserved}
                    />
                  </dd>
                  {/*
                    Spelled out with units rather than left as a bare
                    number: "40 ton of 200 ton reserved" answers "is that a
                    lot?" on its own, which "40" next to "200" somewhere
                    else on the card does not.
                  */}
                  <dd className="mt-0.5 text-[0.72rem] text-text-faint">
                    {row.quantityReserved.toLocaleString()} {row.product.unitOfMeasure} of{' '}
                    {row.quantityOnHand.toLocaleString()} {row.product.unitOfMeasure} reserved
                  </dd>
                </div>
                {showCosts && (
                  <div>
                    <dt className="text-[0.68rem] font-semibold uppercase tracking-wide text-text-faint">
                      Stock value
                    </dt>
                    <dd className="tabular-nums text-text">
                      R {row.stockValue.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </dd>
                  </div>
                )}
              </dl>

              {/*
                Full-width tap targets, in the flow of the card - the whole
                point of this layout.

                No descendant width utility here (`[&_button]:w-full` was
                the first attempt). ReserveCell and QrViewCell render their
                dialogs INLINE - fixed-positioned, but still DOM
                descendants of this cell - so a descendant selector reached
                inside them and stretched every button in the dialog,
                including its ✕, to the card's width. Each trigger button
                carries its own `w-full` instead, which can only ever affect
                the trigger.
              */}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <ReserveCell
                  productId={row.productId}
                  warehouseId={row.warehouseId}
                  availableToReserve={Math.max(0, row.quantityOnHand - row.quantityReserved)}
                />
                <QrViewCell
                  productId={row.productId}
                  productSku={row.product.sku}
                  available={qrCounts[row.productId] ?? 0}
                  unitOfMeasure={row.product.unitOfMeasure}
                />
              </div>
            </li>
          ))}
        </ul>

        <div className="hidden overflow-x-auto min-[992px]:block">
          <table className="w-full min-w-[860px] border-collapse text-[0.86rem]">
            <thead>
              <tr className="text-left text-text-faint">
                <th className="px-5 py-2.5 font-medium">Product</th>
                <th className="px-5 py-2.5 font-medium">Store</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums">On hand</th>
                <th className="px-5 py-2.5 text-center font-medium">Reserve</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums">Reserved</th>
                <th className="px-5 py-2.5 text-center font-medium">QR</th>
                {showCosts && (
                  <>
                    <th className="px-5 py-2.5 text-right font-medium tabular-nums">WAC</th>
                    <th className="px-5 py-2.5 text-right font-medium tabular-nums">Stock value</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {ledgerView.map((row) => (
                <tr key={`${row.productId}::${row.warehouseId}`} className="border-t border-accent/[0.08]">
                  <td className="px-5 py-3">
                    <div className="text-text">{row.product.name}</div>
                    <div className="font-mono-brand text-[0.72rem] text-text-faint">{row.product.sku}</div>
                  </td>
                  <td className="px-5 py-3 text-text-muted">{row.warehouse.code}</td>
                  <td className="px-5 py-3 text-right tabular-nums text-text">
                    {row.quantityOnHand.toLocaleString()} {row.product.unitOfMeasure}
                    {row.isBelowReorderPoint && (
                      <span className="ml-2 rounded-full bg-danger/15 px-2 py-0.5 text-[0.68rem] font-semibold text-danger-text">
                        Low
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-center">
                    <ReserveCell
                      productId={row.productId}
                      warehouseId={row.warehouseId}
                      availableToReserve={Math.max(0, row.quantityOnHand - row.quantityReserved)}
                    />
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    <ReservedCell
                      productId={row.productId}
                      warehouseId={row.warehouseId}
                      quantityReserved={row.quantityReserved}
                    />
                  </td>
                  <td className="px-5 py-3 text-center">
                    <QrViewCell
                      productId={row.productId}
                      productSku={row.product.sku}
                      available={qrCounts[row.productId] ?? 0}
                      unitOfMeasure={row.product.unitOfMeasure}
                    />
                  </td>
                  {showCosts && (
                    <>
                      <td className="px-5 py-3 text-right tabular-nums text-text-muted">
                        R {row.weightedAverageCost.toFixed(2)}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums text-text">
                        R {row.stockValue.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function StatTile({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'warning' }) {
  return (
    <div className="rounded-2xl border border-accent/[0.14] bg-surface p-5">
      <div className="text-[0.78rem] font-semibold text-text-muted">{label}</div>
      <div className={`mt-1.5 font-display text-[1.6rem] font-medium tabular-nums ${tone === 'warning' && value !== '0' ? 'text-danger' : 'text-text'}`}>
        {value}
      </div>
    </div>
  );
}
