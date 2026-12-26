import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission, hasPermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import {
  listDeadlines,
  getComplianceSummary,
  generateDeadlines,
  runReminderSweep,
  todayKey,
  type DeadlineStatus,
} from '@/lib/compliance';

export const dynamic = 'force-dynamic';

const querySchema = z.object({
  clientId: z.string().min(1).optional(),
  assigneeId: z.string().min(1).optional(),
  status: z.enum(['pending', 'in_progress', 'filed', 'acknowledgement_saved', 'paid', 'overdue', 'waived']).optional(),
  dueFrom: z.string().min(8).optional(),
  dueTo: z.string().min(8).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});

const actionSchema = z.object({
  action: z.enum(['generate', 'sweep']),
  clientId: z.string().min(1).optional(),
  monthsForward: z.coerce.number().int().min(1).max(36).default(12),
});

export async function GET(request: Request) {
  try {
    const session = await requirePermission('view_compliance');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const params = Object.fromEntries(new URL(request.url).searchParams.entries());
    const filters = querySchema.parse(params);

    // Managers and administrators see every deadline; everyone else sees only
    // the deadlines assigned to them.
    const canManage = hasPermission(session, 'manage_compliance');
    const assigneeId = canManage ? filters.assigneeId : session.staffId;

    const [deadlines, summary] = await Promise.all([
      listDeadlines({ ...filters, assigneeId }),
      getComplianceSummary(todayKey()),
    ]);
    return NextResponse.json({ deadlines, summary, today: todayKey() });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Compliance deadlines could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_compliance');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = actionSchema.parse(await request.json());
    const actor = { id: session.staffId, name: session.name, role: session.role };

    if (body.action === 'generate') {
      if (!body.clientId) return NextResponse.json({ error: 'A client id is required to generate deadlines.' }, { status: 400 });
      const result = await generateDeadlines(body.clientId, body.monthsForward, actor);
      return NextResponse.json({ generated: result });
    }

    const sweep = await runReminderSweep(todayKey());
    return NextResponse.json({ sweep });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The compliance action could not be completed.' }, { status: 500 });
  }
}

export type { DeadlineStatus };
