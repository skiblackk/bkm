import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { reviewDocument } from '@/lib/document-classification';
import { markDocumentRequestReceived } from '@/lib/engagement-templates';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

const schema = z.object({
  action: z.enum(['approve', 'reclassify', 'flag']),
  documentType: z.string().nullish(),
  classification: z.enum(['accounting', 'tax', 'banking', 'payroll', 'audit', 'legal', 'contract', 'correspondence', 'other']).nullish(),
  clientMatchId: z.string().uuid().nullish(),
  period: z.string().nullish(),
  issue: z.enum(['duplicate', 'unreadable', 'wrong_client', 'missing_period', 'low_confidence', 'unclassified']).nullish(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_documents');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const actor = { id: session.staffId, name: session.name, role: session.role };

    const document = await reviewDocument({ documentId: id, ...body }, actor);

    // Approving a document linked to a checklist item ticks that item and
    // updates the checklist percentage (acceptance step 6).
    if (body.action === 'approve') {
      const linkedItem = (document as { linked_checklist_item?: string | null }).linked_checklist_item;
      if (linkedItem) {
        await markDocumentRequestReceived(linkedItem, id, actor).catch(() => undefined);
      }
    }

    return NextResponse.json({ document });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The review action could not be applied.' }, { status: 500 });
  }
}
