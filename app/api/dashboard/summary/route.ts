import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getMailSlaSummary } from '@/lib/mail-sla';
import { getComplianceSummary, listDeadlines } from '@/lib/compliance';
import { businessDate } from '@/lib/business-clock';

/**
 * Partner and manager dashboard cards. Each count links to a filtered list.
 * Everything is read through the admin client; the caller needs dashboard
 * visibility.
 */
export async function GET() {
  try {
    await requirePermission('view_dashboard');
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ cards: {} });

    const today = businessDate();
    const weekEnd = new Date(`${today}T00:00:00Z`).getTime() + 7 * 86_400_000;

    // Deadlines due this week and overdue (compliance calendar).
    let deadlinesDueThisWeek = 0;
    let overdueDeadlines = 0;
    try {
      const deadlines = await listDeadlines({});
      for (const deadline of deadlines) {
        if (deadline.status === 'overdue') overdueDeadlines += 1;
        else if (new Date(deadline.due_date).getTime() <= weekEnd && new Date(deadline.due_date).getTime() >= new Date(`${today}T00:00:00Z`).getTime()) {
          deadlinesDueThisWeek += 1;
        }
      }
    } catch { /* compliance not configured: the card reads zero */ }

    // Engagements by stage.
    const { data: stages } = await admin.from('engagements').select('stage');
    const engagementsByStage: Record<string, number> = {};
    for (const row of stages ?? []) {
      const stage = String(row.stage ?? 'not_started');
      engagementsByStage[stage] = (engagementsByStage[stage] ?? 0) + 1;
    }

    // Files waiting for review or sign-off (engagements in review stages).
    const waitingForSignoff = (engagementsByStage['in_review'] ?? 0) + (engagementsByStage['partner_signoff'] ?? 0);

    // Documents waiting for a decision (review queue).
    const { count: reviewQueueSize } = await admin.from('document_extractions').select('id', { count: 'exact', head: true }).neq('review_status', 'filed');

    // Outstanding evidence items across all engagements.
    const { count: outstandingDocuments } = await admin.from('document_request_items').select('id', { count: 'exact', head: true }).eq('received', false);

    // New leads.
    const { count: newLeads } = await admin.from('leads').select('id', { count: 'exact', head: true }).eq('stage', 'new');

    // Mail SLA.
    const mailSla = await getMailSlaSummary();

    return NextResponse.json({
      cards: {
        deadlinesDueThisWeek,
        overdueDeadlines,
        engagementsByStage,
        engagementsInReview: engagementsByStage['in_progress'] ?? 0,
        waitingForSignoff,
        reviewQueueSize: reviewQueueSize ?? 0,
        outstandingDocuments: outstandingDocuments ?? 0,
        mailAwaitingReply: mailSla.awaitingReply,
        mailNearBreach: mailSla.nearBreach,
        mailBreached: mailSla.breached,
        newLeads: newLeads ?? 0,
      },
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The dashboard summary could not be loaded.' }, { status: 500 });
  }
}
