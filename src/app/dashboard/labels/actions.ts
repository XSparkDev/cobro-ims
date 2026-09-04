'use server';

/**
 * Server Functions behind QR codes. Three distinct jobs, deliberately kept
 * apart because different people do them:
 *
 *   - VIEW (getAvailableQrCodesAction) - Overview's QR button. Shows the
 *     codes that already exist for a product, rendered as real scannable
 *     symbols, so someone standing at the screen with a phone can scan them
 *     straight off it. Reads only; makes nothing.
 *   - REQUEST (requestQrCodesAction) - Overview's "Request QR" button, for
 *     everyone who can't generate. Records an ask against a product; makes
 *     no codes.
 *   - GENERATE (generateQrCodesAction) - Product catalogue's QR button,
 *     admin-only in practice because that page is. This is the only thing
 *     here that actually mints codes.
 */

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import {
  auditLogRepository,
  productRepository,
  qrCodeRepository,
  qrRequestRepository,
  userRepository,
} from '@/lib/data';
import { hasPermission } from '@/lib/permissions';
import { generateQrDataUrl } from '@/lib/services/qrcode';

export interface GenerateQrResult {
  ok: boolean;
  message: string;
  codes: string[];
}

/**
 * Mints codes. Gated on `manage_catalogue` - the same permission that gets
 * someone onto the Product catalogue in the first place, which is where
 * this is now reached from. Everyone else raises a request instead
 * (requestQrCodesAction below), which is the whole point of the split.
 */
export async function generateQrCodesAction(
  productId: string,
  quantity: number,
  /** Set when this generate is fulfilling a specific request, so the queue can be closed in the same step. */
  fulfillsRequestId?: string
): Promise<GenerateQrResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.', codes: [] };
  if (!(await hasPermission(session, 'manage_catalogue'))) {
    return { ok: false, message: "Your role cannot generate QR codes. Use Request QR's instead.", codes: [] };
  }

  const qty = Math.trunc(Number(quantity));
  if (!Number.isFinite(qty) || qty < 1 || qty > 200) {
    return { ok: false, message: 'Enter a quantity between 1 and 200.', codes: [] };
  }

  const product = await productRepository.getById(productId);
  if (!product) return { ok: false, message: 'That product could not be found.', codes: [] };

  try {
    const batch = await qrCodeRepository.generateBatch(productId, qty);
    if (fulfillsRequestId) await qrRequestRepository.fulfill(fulfillsRequestId, session.id, qty);

    await auditLogRepository.write({
      tableName: 'product_qr_codes',
      recordId: product.id,
      action: 'insert',
      changedBy: session.id,
      after: { productId: product.id, sku: product.sku, quantity: qty, codes: batch.map((c) => c.code) },
    });
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/products');
    revalidatePath('/dashboard/labels');
    return {
      ok: true,
      message: `Generated ${qty} QR code${qty === 1 ? '' : 's'} for ${product.sku}.`,
      codes: batch.map((c) => c.code),
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not generate QR codes.', codes: [] };
  }
}

export interface RequestQrResult {
  ok: boolean;
  message: string;
}

/**
 * Records an ask - no codes are made here. Anyone signed in may request:
 * running out of stickers is a floor problem, and making the person who
 * hit it go find an admin to even lodge the request would be the delay
 * this exists to remove.
 */
export async function requestQrCodesAction(
  productId: string,
  quantity: number,
  note?: string | null
): Promise<RequestQrResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };

  const qty = Math.trunc(Number(quantity));
  if (!Number.isFinite(qty) || qty < 1 || qty > 500) {
    return { ok: false, message: 'Enter a quantity between 1 and 500.' };
  }

  const product = await productRepository.getById(productId);
  if (!product) return { ok: false, message: 'Pick which product you need QR codes for.' };

  try {
    const request = await qrRequestRepository.create({
      productId,
      quantity: qty,
      note: note?.trim() ? note.trim() : null,
      requestedBy: session.id,
    });
    await auditLogRepository.write({
      tableName: 'qr_code_requests',
      recordId: request.id,
      action: 'insert',
      changedBy: session.id,
      after: request,
    });
    revalidatePath('/dashboard/products');
    return {
      ok: true,
      message: `Requested ${qty} QR code${qty === 1 ? '' : 's'} for ${product.sku} - ${product.name}.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not send that request.' };
  }
}

export interface QrRequestView {
  id: string;
  productId: string;
  productSku: string;
  productName: string;
  quantity: number;
  note: string | null;
  requestedByName: string;
  requestedAt: string;
}

/** The pending queue an admin sees on Product catalogue. */
export async function listPendingQrRequestsAction(): Promise<QrRequestView[]> {
  const session = await getSession();
  if (!session) return [];
  if (!(await hasPermission(session, 'manage_catalogue'))) return [];

  const [requests, products, users] = await Promise.all([
    qrRequestRepository.list('pending'),
    productRepository.list(),
    userRepository.list(),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const userById = new Map(users.map((u) => [u.id, u]));

  return requests.map((r) => ({
    id: r.id,
    productId: r.productId,
    productSku: productById.get(r.productId)?.sku ?? 'Unknown SKU',
    productName: productById.get(r.productId)?.name ?? 'Unknown product',
    quantity: r.quantity,
    note: r.note,
    requestedByName: userById.get(r.requestedBy)?.fullName ?? 'Unknown user',
    requestedAt: r.requestedAt,
  }));
}

export async function declineQrRequestAction(requestId: string): Promise<RequestQrResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: 'Your session has expired. Please sign in again.' };
  if (!(await hasPermission(session, 'manage_catalogue'))) {
    return { ok: false, message: 'Your role cannot handle QR requests.' };
  }
  try {
    await qrRequestRepository.decline(requestId, session.id);
    revalidatePath('/dashboard/products');
    return { ok: true, message: 'Request declined.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Could not decline that request.' };
  }
}

export interface AvailableQrCode {
  code: string;
  /** A real, scannable QR PNG as a data URL - this is what a phone camera reads off the screen. */
  dataUrl: string;
}

export interface AvailableQrCodes {
  ok: boolean;
  message: string | null;
  productSku: string;
  productName: string;
  total: number;
  codes: AvailableQrCode[];
}

/**
 * The codes a product currently has spare, rendered ready to scan.
 *
 * Capped: a product with 200 spare labels does not need 200 QR images
 * pushed down the wire to answer "show me one to scan". The cap is on
 * symbols rendered, not on the `total` reported, so the count stays honest
 * even when the list is trimmed.
 */
const MAX_VIEWABLE_CODES = 24;

export async function getAvailableQrCodesAction(productId: string): Promise<AvailableQrCodes> {
  const session = await getSession();
  const empty = (message: string): AvailableQrCodes => ({
    ok: false,
    message,
    productSku: '',
    productName: '',
    total: 0,
    codes: [],
  });
  if (!session) return empty('Your session has expired. Please sign in again.');

  const product = await productRepository.getById(productId);
  if (!product) return empty('That product could not be found.');

  const all = await qrCodeRepository.listByProduct(productId);
  const available = all.filter((c) => c.status === 'available');
  const shown = available.slice(0, MAX_VIEWABLE_CODES);
  const codes = await Promise.all(
    shown.map(async (c) => ({ code: c.code, dataUrl: await generateQrDataUrl(c.code) }))
  );

  return {
    ok: true,
    message: null,
    productSku: product.sku,
    productName: product.name,
    total: available.length,
    codes,
  };
}
