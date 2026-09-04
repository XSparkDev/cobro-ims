'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ScanSessionPanel } from '@/app/dashboard/scan-session-panel';
import { showSuccessToast } from '@/components/success-toast';

/**
 * Overview's "Scan to use" button.
 *
 * It means what it says: THIS device scans the physical label. It does not
 * put a QR code on screen for something else to read.
 *
 * That distinction is the whole history of this component. It used to open a
 * QR DISPLAY - one big symbol, Previous / Next code, "point a phone at this"
 * - which is a different workflow with a different actor: the screen shows,
 * another device scans. On a phone that was impossible (one device can't
 * scan its own screen) and on a desktop it was still the wrong half of the
 * transaction for a button labelled "scan". Both viewports now open the real
 * scanner (see scan-session-panel.tsx), which drives the same CameraScanner
 * and the same typed/USB code field the rest of the app already uses.
 *
 * The count in the label is the pool of codes still available for this
 * product; it is also the session's target, captured when the panel opens.
 */
export function QrViewCell({
  productId,
  productSku,
  available,
  unitOfMeasure,
}: {
  productId: string;
  productSku: string;
  available: number;
  unitOfMeasure: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  function finish(scanned: number) {
    setOpen(false);
    if (scanned > 0) {
      showSuccessToast(`${scanned.toLocaleString()} ${unitOfMeasure} scanned successfully.`);
    }
    /*
      Each accepted scan already changed real state the instant it happened
      (lookupBarcodeAction flips that code to 'used' server-side) - this just
      catches the page's OWN copies of "available" up to it, the same way the
      request queues refresh after being resolved.
    */
    router.refresh();
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={available <= 0}
        title={
          available > 0
            ? 'Scan this product’s physical labels with the camera or a scanner'
            : 'No spare QR codes for this product yet'
        }
        className="w-full rounded-lg border border-accent/30 bg-surface-2 px-2.5 py-1 text-[0.76rem] font-semibold text-accent-strong transition-colors hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {/*
          "Scan to use", not "QR". The old label named the thing; this names
          the action. The count stays because "none left" is the one case
          where pressing it is pointless, and the button is disabled for
          exactly that reason.
        */}
        Scan to use ({available})
      </button>

      {open && (
        <ScanSessionPanel
          title="Scan to use"
          subtitle={productSku}
          intro="Scan an item to start counting it. Nothing is posted yet."
          productId={productId}
          productSku={productSku}
          expected={available}
          unitOfMeasure={unitOfMeasure}
          doneLabel="Done"
          shortfallTitle="Some units aren't accounted for"
          shortfallBody={(scanned, missing) =>
            `Expecting ${available.toLocaleString()} ${unitOfMeasure} of ${productSku}, but ${scanned.toLocaleString()} ${
              scanned === 1 ? 'was' : 'were'
            } scanned - ${missing.toLocaleString()} missing. Use the ${scanned.toLocaleString()} you counted, or keep scanning to find the rest.`
          }
          shortfallConfirmLabel={(scanned) => `Use ${scanned.toLocaleString()} anyway`}
          onClose={() => finish(0)}
          onComplete={finish}
        />
      )}
    </>
  );
}
