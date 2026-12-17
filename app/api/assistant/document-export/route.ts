import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { makeApprovedPdf, makeProposalWord } from '@/lib/assistant-document-export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function downloadName(value: string) {
  const clean = value.replace(/\.[^.]+$/, '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  return clean || 'BKM-client-document';
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    const type = request.headers.get('content-type') ?? '';

    if (type.includes('application/json')) {
      const payload = await request.json().catch(() => null) as { content?: unknown; filename?: unknown; format?: unknown } | null;
      if (typeof payload?.content !== 'string' || payload.content.trim().length < 40 || payload.content.length > 80_000) {
        return NextResponse.json({ error: 'The draft is empty or too large to export.' }, { status: 400 });
      }
      if (payload.format !== 'docx') return NextResponse.json({ error: 'Only editable Word drafts can be downloaded from this step.' }, { status: 400 });
      const buffer = await makeProposalWord(payload.content);
      const filename = downloadName(typeof payload.filename === 'string' ? payload.filename : 'BKM-DRAFT') + '-DRAFT.docx';
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    if (!type.includes('multipart/form-data')) {
      return NextResponse.json({ error: 'Choose the edited Word draft first.' }, { status: 415 });
    }
    const form = await request.formData();
    if (form.get('approved') !== 'true') return NextResponse.json({ error: 'Approval is required before creating the PDF.' }, { status: 400 });
    const file = form.get('file');
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.docx')) {
      return NextResponse.json({ error: 'Upload the edited Word file (.docx) before approving it.' }, { status: 400 });
    }
    if (file.size < 100 || file.size > 20 * 1024 * 1024) {
      return NextResponse.json({ error: 'The Word file must be under 20 MB.' }, { status: 400 });
    }

    // Final PDF creation is a deliberate approval action and limited to staff
    // who may issue quotations. The uploaded edited file, not the chat draft,
    // is the source of the approved PDF.
    await requirePermission('issue_quotations');
    const buffer = Buffer.from(await file.arrayBuffer());
    const pdf = await makeApprovedPdf(buffer);
    const filename = downloadName(file.name) + '-APPROVED.pdf';
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The document could not be exported.';
    const status = /permission|not authorised|not authorized/i.test(message) ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
