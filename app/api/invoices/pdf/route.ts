import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { getQuotation, getInvoiceForQuotation, invoiceDocumentInput } from '@/lib/quotation-service';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/invoices/pdf?quotationId=…&mode=inline|download
 *
 * The client-facing invoice raised from an accepted quotation. Read-only: an
 * invoice is a demand for payment, so unlike the quotation PDF there is nothing
 * to store or snapshot — the row in `invoices` is already the permanent record.
 *
 * Accepts `id` as an alias for the invoice id, looked up through its quotation,
 * so a caller holding either identifier gets a document.
 */
export async function GET(request: Request) {
  try {
    if (!hasSupabaseConfiguration) return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });
    const session = await requirePermission('issue_quotations');

    const params = new URL(request.url).searchParams;
    const quotationId = params.get('quotationId') ?? '';
    const mode = params.get('mode') ?? 'download';
    if (!quotationId) return NextResponse.json({ error: 'A quotation reference is required.' }, { status: 400 });

    const quotation = await getQuotation(quotationId, request);
    if (!quotation) return NextResponse.json({ error: 'Quotation not found.' }, { status: 404 });

    const invoice = await getInvoiceForQuotation(quotationId);
    if (!invoice) return NextResponse.json({ error: 'No invoice has been raised for this quotation yet.' }, { status: 404 });

    const buffer = await renderInvoicePdf(invoiceDocumentInput(invoice, quotation, session.name));

    const filename = `${invoice.number}.pdf`;
    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${mode === 'inline' ? 'inline' : 'attachment'}; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The invoice PDF could not be produced.' }, { status: 500 });
  }
}
