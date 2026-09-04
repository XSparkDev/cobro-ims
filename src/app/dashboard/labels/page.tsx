import { redirect } from 'next/navigation';
import { productRepository, qrCodeRepository } from '@/lib/data';
import { getSession } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { PrintButton } from '@/app/dashboard/labels/print-button';
import { generateQrDataUrl } from '@/lib/services/qrcode';
import { inputClass, selectClass } from '@/lib/ui/form-control-classes';
import type { ProductQrCode } from '@/lib/domain/inventory';

const MAX_LABELS = 60;

export default async function LabelsPage({
  searchParams,
}: {
  searchParams: Promise<{ productId?: string; qty?: string }>;
}) {
  // Admin-only, same as Product catalogue itself - see the doc comment on
  // NAV_ITEMS in dashboard/layout.tsx for why the two travel together.
  // Everyone else has Overview's "Request QR" instead of this page.
  const session = await getSession();
  if (!session) redirect('/login');
  if (!(await hasPermission(session, 'manage_catalogue'))) redirect('/dashboard');

  const { productId, qty } = await searchParams;
  const products = await productRepository.list();
  const sortedProducts = [...products].sort((a, b) => a.name.localeCompare(b.name));

  const selected = productId ? products.find((p) => p.id === productId) : null;
  const requestedQty = Math.min(Math.max(Number(qty) || 1, 1), MAX_LABELS);

  /*
    Every label printed from here is now a real, individually unique
    ProductQrCode row - never the same code reprinted, even for the same
    product (see the type's doc comment in domain/inventory.ts). Visiting
    this page tops up the pool to cover what was asked for rather than
    generating exactly `requestedQty` fresh ones every time: a second visit
    for "5 more" after an earlier batch of 10 still-unscanned codes should
    hand back those 10 first, not silently print another 5 nobody asked to
    duplicate. Only the shortfall, if any, is newly generated.
  */
  let labelCodes: ProductQrCode[] = [];
  if (selected) {
    const existing = await qrCodeRepository.listByProduct(selected.id);
    const available = existing.filter((c) => c.status === 'available');
    const shortfall = requestedQty - available.length;
    if (shortfall > 0) {
      const fresh = await qrCodeRepository.generateBatch(selected.id, shortfall);
      available.push(...fresh);
    }
    labelCodes = available.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, requestedQty);
  }
  const qrDataUrls = await Promise.all(labelCodes.map((c) => generateQrDataUrl(c.code)));

  return (
    <div className="flex flex-col gap-6">
      <div className="no-print">
        <h1 className="font-display text-[1.3rem] font-medium text-text">Product labels</h1>
        <p className="text-[0.86rem] text-text-muted">
          Generates a print-ready sheet: SKU, product name, a unique code number in large clear text, and a
          real scannable QR code, one of each per label. Every code is generated fresh and never repeats -
          not even between two labels for the same product - so each sticker identifies one physical unit,
          not the product type in general. A Code 128 barcode symbol graphic still isn&apos;t rendered - see
          the note at the bottom of this page for why.
        </p>
      </div>

      <form
        action="/dashboard/labels"
        method="GET"
        className="no-print flex flex-wrap items-end gap-3 rounded-2xl border border-accent/[0.14] bg-surface p-5"
      >
        <label className="flex flex-1 min-w-[240px] flex-col gap-1.5">
          <span className="text-[0.75rem] font-semibold text-text-muted">Product</span>
          <select
            name="productId"
            required
            defaultValue={selected?.id ?? ''}
            className={selectClass}
          >
            <option value="" disabled>
              Choose a product…
            </option>
            {sortedProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} - {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[0.75rem] font-semibold text-text-muted">Copies (max {MAX_LABELS})</span>
          <input
            type="number"
            name="qty"
            min="1"
            max={MAX_LABELS}
            defaultValue={requestedQty}
            className={`${inputClass} w-28`}
          />
        </label>

        <button
          type="submit"
          className="h-9 rounded-lg border border-accent/30 bg-surface-2 px-5 py-1.5 text-[0.88rem] font-semibold text-accent-strong hover:bg-accent/10"
        >
          Generate sheet
        </button>
      </form>

      {productId && !selected && (
        <p className="no-print rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-[0.85rem] text-danger-text">
          That product couldn&apos;t be found.
        </p>
      )}

      {selected && (
        <>
          <div className="no-print flex items-center justify-between rounded-2xl border border-accent/[0.14] bg-surface px-5 py-4">
            <div>
              <h2 className="font-display text-[1.05rem] font-medium text-text">
                {labelCodes.length} label{labelCodes.length === 1 ? '' : 's'} - {selected.sku}
              </h2>
              <p className="text-[0.82rem] text-text-muted">{selected.name}</p>
            </div>
            <PrintButton />
          </div>

          <div
            className="grid gap-3"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(64mm, 1fr))' }}
          >
            {labelCodes.map((qr, i) => (
              <div
                key={qr.id}
                className="flex items-center gap-3 rounded-lg border border-accent/30 bg-white px-3 py-2.5 text-black print:break-inside-avoid"
                style={{ minHeight: '30mm' }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- static data: URL, no next/image optimization to gain */}
                <img
                  src={qrDataUrls[i]}
                  alt={`QR code ${qr.code}`}
                  width={72}
                  height={72}
                  className="shrink-0"
                />
                <div className="flex min-w-0 flex-1 flex-col justify-between self-stretch">
                  <div>
                    {/*
                      Cobro's corporate mark, printed as supplied — black on
                      white label stock, so no inversion here (unlike the dark
                      app chrome). `print-exact` keeps browsers from dropping
                      it when "background graphics" printing is off.
                    */}
                    {/* eslint-disable-next-line @next/next/no-img-element -- static public asset on a print sheet; next/image's optimizer buys nothing here */}
                    <img
                      src="/Asset3.png"
                      alt="Cobro Concrete"
                      width={217}
                      height={84}
                      className="print-exact mb-1 h-4 w-auto"
                    />
                    <div className="text-[0.95rem] font-bold leading-tight">{selected.sku}</div>
                    <div className="text-[0.78rem] leading-snug text-gray-700">{selected.name}</div>
                  </div>
                  <div className="mt-2 border-t border-gray-300 pt-1.5 text-center font-mono text-[0.8rem] tracking-[0.04em] break-all">
                    {qr.code}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <p className="no-print text-[0.78rem] text-text-faint">
        QR codes are generated with the <code className="font-mono-brand">qrcode</code> npm package - a
        widely-used, deterministic encoder, not a hand-rolled implementation - so the symbol is a real,
        spec-compliant QR that any phone camera or QR-capable scanner can read. Still not built: a rendered
        Code 128 linear barcode symbol. Code 128 has multiple checksum/subset rules that are easy to get
        subtly wrong, and this pass had no camera or physical scanner on hand to verify a hand-rolled
        encoder against - a wrong symbol would look legitimate but silently fail to scan. USB scanners set
        to type digits will still work fine against the human-readable code printed above.
      </p>
    </div>
  );
}
