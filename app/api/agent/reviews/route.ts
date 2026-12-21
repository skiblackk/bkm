import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { RegisterRecordSchema } from '@/lib/ai/schemas';
import { recordAiActivity } from '@/lib/ai/activity';

export const dynamic = 'force-dynamic';

const entrySchema = z.object({
  findingKey: z.string().min(1).max(300),
  record: RegisterRecordSchema,
  action: z.enum(['approved','flagged','reclassified']),
  finalClassification: z.string().max(200).optional(),
  note: z.string().max(1000).optional(),
});
const postSchema = z.object({ entries: z.array(entrySchema).min(1).max(100) });

export async function GET() {
  try {
    const session = await requirePermission('use_assistant');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Register review storage is unavailable.' }, { status: 503 });
    const { data: reviews, error } = await admin.from('ai_register_reviews').select('id,finding_key,source_id,record,status,final_classification,review_note,reviewed_by,reviewed_at,updated_at').eq('profile_id', session.staffId).order('updated_at',{ascending:false}).limit(1000);
    if (error) return NextResponse.json({ error: error.message }, { status: 503 });
    const ids = (reviews ?? []).map((row) => row.id);
    const { data: events, error: eventError } = ids.length
      ? await admin.from('ai_register_review_events').select('id,review_id,action,previous_classification,final_classification,note,actor_id,created_at').eq('profile_id',session.staffId).in('review_id',ids).order('created_at',{ascending:false}).limit(2000)
      : { data: [], error: null };
    if (eventError) return NextResponse.json({ error: eventError.message }, { status: 503 });
    return NextResponse.json({ reviews: reviews ?? [], events: events ?? [] });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Register reviews could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_clients');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { entries } = postSchema.parse(await request.json());
    if (entries.some((entry) => entry.action === 'reclassified' && !entry.finalClassification?.trim())) return NextResponse.json({ error: 'Enter a new classification for each reclassification.' }, { status: 400 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Register review storage is unavailable.' }, { status: 503 });
    const reviewedAt = new Date().toISOString();
    const events: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
      const finalClassification = entry.action === 'reclassified' ? entry.finalClassification!.trim() : entry.action === 'approved' ? entry.record.classification : null;
      const { data: saved, error } = await admin.from('ai_register_reviews').upsert({
        profile_id: session.staffId,
        finding_key: entry.findingKey,
        source_id: entry.record.sourceId ?? null,
        record: entry.record,
        status: entry.action,
        final_classification: finalClassification,
        review_note: entry.note ?? null,
        reviewed_by: session.staffId,
        reviewed_at: reviewedAt,
        updated_at: reviewedAt,
      },{ onConflict:'profile_id,finding_key' }).select('id').single();
      if (error || !saved?.id) return NextResponse.json({ error: error?.message ?? 'Could not save a review disposition.' }, { status: 503 });
      const event = { review_id: saved.id, profile_id: session.staffId, actor_id: session.staffId, action: entry.action, previous_classification: entry.record.classification, final_classification: finalClassification, note: entry.note ?? null };
      const { error: eventError } = await admin.from('ai_register_review_events').insert(event);
      if (eventError) return NextResponse.json({ error: `Review was stored but its audit event could not be recorded: ${eventError.message}` }, { status: 503 });
      events.push({ findingKey: entry.findingKey, action: entry.action, previousClassification: entry.record.classification, finalClassification, reviewedAt });
    }
    await recordAiActivity({ assistant: 'register', action: 'finding_review_batch', actorId: session.staffId, inputRef: { findingKeys: entries.map((entry)=>entry.findingKey) }, output: events, finalOutput: events, approvedBy: session.staffId, approvedAt: reviewedAt, edited: entries.some((entry)=>entry.action==='reclassified') });
    return NextResponse.json({ saved: entries.length, reviewedAt });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? 'Invalid review request.' }, { status: 400 });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Register review could not be saved.' }, { status: 500 });
  }
}
