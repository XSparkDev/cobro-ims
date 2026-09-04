'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/auth';
import { auditLogRepository, productRepository } from '@/lib/data';
import { hasPermission } from '@/lib/permissions';

export interface CreateProductFormState {
  error: string | null;
  success: string | null;
}

export async function createProductAction(
  _prevState: CreateProductFormState,
  formData: FormData
): Promise<CreateProductFormState> {
  const session = await getSession();
  if (!session) return { error: 'Your session has expired. Please sign in again.', success: null };
  if (!(await hasPermission(session, 'manage_catalogue'))) {
    return { error: 'Your role does not have permission to manage the product catalogue.', success: null };
  }

  const sku = String(formData.get('sku') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const unitOfMeasure = String(formData.get('unitOfMeasure') ?? '').trim();
  const reorderPointRaw = formData.get('reorderPoint');
  const reorderQuantityRaw = formData.get('reorderQuantity');
  const unitPriceRaw = String(formData.get('unitPrice') ?? '').trim();

  if (!sku || !name || !unitOfMeasure) {
    return { error: 'SKU, name and unit of measure are required.', success: null };
  }

  try {
    const product = await productRepository.create({
      sku,
      name,
      unitOfMeasure,
      // No barcode field on this form anymore - a product is created bare
      // and gets its scannable codes afterwards, generated (not typed) via
      // the QR button on the catalogue row or Overview's Request QR. See
      // ProductQrCode in domain/inventory.ts for why: a single hand-typed
      // barcode can't be unique per physical unit the way a generated code is.
      barcode: null,
      reorderPoint: reorderPointRaw ? Number(reorderPointRaw) : null,
      reorderQuantity: reorderQuantityRaw ? Number(reorderQuantityRaw) : null,
      unitPrice: unitPriceRaw === '' ? null : Number(unitPriceRaw),
    });
    await auditLogRepository.write({
      tableName: 'products',
      recordId: product.id,
      action: 'insert',
      changedBy: session.id,
      after: product,
    });
    revalidatePath('/dashboard/products');
    return { error: null, success: `Added ${product.sku} - ${product.name}.` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not create product.', success: null };
  }
}
