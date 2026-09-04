import { redirect } from 'next/navigation';
import { productRepository, qrCodeRepository, stockLedgerRepository } from '@/lib/data';
import { NewProductForm } from '@/app/dashboard/products/new-product-form';
import { PriceCell } from '@/app/dashboard/products/price-cell';
import { QrCell } from '@/app/dashboard/products/qr-cell';
import { QrRequests } from '@/app/dashboard/products/qr-requests';
import { listPendingQrRequestsAction } from '@/app/dashboard/labels/actions';
import { StockRequests } from '@/app/dashboard/products/stock-requests';
import { listPendingStockRequestsAction } from '@/app/dashboard/reserve-actions';
import { getSession } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { canSeeCosts } from '@/lib/costs';

export default async function ProductsPage() {
  // Admin-only - see the doc comment on NAV_ITEMS in dashboard/layout.tsx.
  // Everyone else has Overview's "Request QR" instead of this whole page.
  const session = await getSession();
  if (!session) redirect('/login');
  if (!(await hasPermission(session, 'manage_catalogue'))) redirect('/dashboard');

  const [products, ledgerEntries, pendingQrRequests, pendingStockRequests] = await Promise.all([
    productRepository.list(),
    stockLedgerRepository.listAll(),
    listPendingQrRequestsAction(),
    listPendingStockRequestsAction(),
  ]);
  const canEditPrice = await hasPermission(session, 'manage_pricing');
  const costsVisible = await canSeeCosts(session);
  const sorted = [...products].sort((a, b) => a.name.localeCompare(b.name));

  // On-hand is per product+warehouse in the ledger; the catalogue shows one
  // "available units" figure per product, so every warehouse's row for it
  // is summed here rather than the page reaching back into the ledger per
  // row - one pass over what listAll() already returned.
  const onHandByProduct = new Map<string, number>();
  for (const entry of ledgerEntries) {
    onHandByProduct.set(entry.productId, (onHandByProduct.get(entry.productId) ?? 0) + entry.quantityOnHand);
  }
  const availableQrByProduct = new Map(
    await Promise.all(products.map(async (p) => [p.id, await qrCodeRepository.countAvailable(p.id)] as const))
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-[1.3rem] font-medium text-text">Product catalogue</h1>
        <p className="text-[0.86rem] text-text-muted">
          SKUs, units of measure, barcodes and reorder thresholds. Flat parent → component{' '}
          <a href="/dashboard/bom" className="text-accent-strong hover:underline">
            bills of materials
          </a>{' '}
          are built; whether Cobro needs nested/multi-level BOM is still a{' '}
          <span className="text-accent-strong">BUSINESS DECISION REQUIRED</span> item - see docs/ARCHITECTURE.md.
        </p>
      </div>

      <StockRequests requests={pendingStockRequests} />

      <QrRequests requests={pendingQrRequests} />

      <section className="rounded-2xl border border-accent/[0.14] bg-surface p-5">
        <h2 className="mb-1 font-display text-[1.05rem] font-medium text-text">Bulk data import</h2>
        <p className="mb-4 text-[0.83rem] text-text-muted">
          For loading Cobro&apos;s real inventory in one batch rather than adding items one at a time below.
          Download both templates, fill them in (see the included instructions for exactly what each column
          means), and send the completed files to X Spark to load. <strong className="text-text-muted">
          Not yet automatic</strong> - there&apos;s no in-app upload screen yet, so a completed file is
          currently loaded by X Spark on Cobro&apos;s behalf, not self-service. See{' '}
          <span className="text-accent-strong">BUSINESS DECISION REQUIRED</span> / next steps in
          docs/ARCHITECTURE.md.
        </p>
        <div className="flex flex-wrap gap-3">
          <a
            href="/templates/product-import-template.csv"
            download
            className="rounded-lg border border-accent/30 bg-surface-2 px-4 py-2.5 text-[0.85rem] font-semibold text-accent-strong hover:bg-accent/10"
          >
            Download product template (CSV)
          </a>
          <a
            href="/templates/opening-stock-import-template.csv"
            download
            className="rounded-lg border border-accent/30 bg-surface-2 px-4 py-2.5 text-[0.85rem] font-semibold text-accent-strong hover:bg-accent/10"
          >
            Download opening stock template (CSV)
          </a>
          <a
            href="/templates/README.txt"
            className="rounded-lg border border-accent/[0.14] px-4 py-2.5 text-[0.85rem] font-semibold text-text-muted hover:text-accent-strong"
          >
            Read the instructions
          </a>
        </div>
      </section>

      <NewProductForm />

      <section className="rounded-2xl border border-accent/[0.14] bg-surface">
        <div className="border-b border-accent/[0.14] px-5 py-4">
          <h2 className="font-display text-[1.05rem] font-medium text-text">{sorted.length} products</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-[0.86rem]">
            <thead>
              <tr className="text-left text-text-faint">
                <th className="px-5 py-2.5 font-medium">SKU</th>
                <th className="px-5 py-2.5 font-medium">Name</th>
                <th className="px-5 py-2.5 font-medium">UoM</th>
                <th className="px-5 py-2.5 font-medium">Barcode</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums">Price</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums">Available units</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums">Reorder point</th>
                <th className="px-5 py-2.5 text-right font-medium tabular-nums" title="Available units as a percentage of the reorder point - the stock health at a glance.">
                  Stock health
                </th>
                <th className="px-5 py-2.5 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((p) => {
                const onHand = onHandByProduct.get(p.id) ?? 0;
                const availableQr = availableQrByProduct.get(p.id) ?? 0;
                /*
                  "Stock health": available units as a percentage of the
                  reorder point, not of some target/max stock level - Cobro
                  doesn't record a target, only the reorder floor, so the
                  floor is the only threshold this can honestly be measured
                  against. Null (not a percentage) when no reorder point is
                  set at all, since "0% of nothing" is meaningless, not zero.
                */
                const healthPct = p.reorderPoint ? Math.round((onHand / p.reorderPoint) * 100) : null;
                const healthTone =
                  healthPct === null
                    ? 'text-text-faint'
                    : healthPct < 50
                      ? 'text-danger-text'
                      : healthPct < 100
                        ? 'text-[#FE5000]'
                        : 'text-accent-strong';
                const healthLabel =
                  healthPct === null ? 'No threshold set' : healthPct < 50 ? 'Critical' : healthPct < 100 ? 'Low' : 'Healthy';

                return (
                  <tr key={p.id} className="border-t border-accent/[0.08]">
                    <td className="px-5 py-3 font-mono-brand text-[0.78rem] text-text">{p.sku}</td>
                    <td className="px-5 py-3 text-text">{p.name}</td>
                    <td className="px-5 py-3 text-text-muted">{p.unitOfMeasure}</td>
                    <td className="px-5 py-3 font-mono-brand text-[0.76rem] text-text-muted">{p.barcode ?? '-'}</td>
                    <td className="px-5 py-3 text-right tabular-nums">
                      <PriceCell
                        productId={p.id}
                        sku={p.sku}
                        unitPrice={p.unitPrice}
                        canEdit={canEditPrice}
                        costsVisible={costsVisible}
                      />
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-text">
                      {onHand.toLocaleString()} {p.unitOfMeasure}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-text-muted">
                      {p.reorderPoint?.toLocaleString() ?? '-'}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums">
                      <span className={`font-semibold ${healthTone}`} title={healthLabel}>
                        {healthPct === null ? '—' : `${healthPct}%`}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex items-center justify-end gap-3">
                        <QrCell productId={p.id} sku={p.sku} available={availableQr} />
                        <a href={`/dashboard/bom?productId=${p.id}`} className="text-[0.78rem] font-semibold text-accent-strong hover:underline">
                          BOM
                        </a>
                        <a href={`/dashboard/labels?productId=${p.id}`} className="text-[0.78rem] font-semibold text-accent-strong hover:underline">
                          Print labels
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
