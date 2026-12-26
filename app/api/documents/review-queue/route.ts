import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export async function GET(request: Request) {
  try {
    await requirePermission('manage_documents');
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ documents: [], summary: { filed: 0, needsReview: 0, broken: 0 } });

    const url = new URL(request.url);
    const status = url.searchParams.get('status'); // needs_review | broken | all
    const limit = Math.min(200, Number(url.searchParams.get('limit') ?? 100));

    let query = admin
      .from('document_extractions')
      .select('id, filename, status, summary, created_at, extracted_json, document_type, classification, client_match, period, confidence, review_status, issues, checksum, linked_checklist_item')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (status && status !== 'all') query = query.eq('review_status', status);
    else query = query.neq('review_status', 'filed');

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const { count: filed } = await admin.from('document_extractions').select('id', { count: 'exact', head: true }).eq('review_status', 'filed');
    const { count: needsReview } = await admin.from('document_extractions').select('id', { count: 'exact', head: true }).eq('review_status', 'needs_review');
    const { count: broken } = await admin.from('document_extractions').select('id', { count: 'exact', head: true }).eq('review_status', 'broken');

    return NextResponse.json({
      documents: (data ?? []).map((row) => ({
        id: row.id,
        filename: row.filename,
        documentType: row.document_type,
        classification: row.classification,
        clientMatch: row.client_match,
        period: row.period,
        confidence: row.confidence,
        reviewStatus: row.review_status,
        issues: row.issues ?? [],
        checksum: row.checksum,
        linkedChecklistItem: row.linked_checklist_item,
        createdAt: row.created_at,
      })),
      summary: { filed: filed ?? 0, needsReview: needsReview ?? 0, broken: broken ?? 0 },
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The review queue could not be loaded.' }, { status: 500 });
  }
}
