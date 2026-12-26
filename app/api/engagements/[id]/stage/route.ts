import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { setEngagementStage } from '@/lib/engagement-templates';

const schema = z.object({ stage: z.enum(['not_started', 'in_progress', 'in_review', 'partner_signoff', 'completed']), note: z.string().max(400).default('') });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagements');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const result = await setEngagementStage(id, body.stage, { id: session.staffId, name: session.name, role: session.role }, body.note);
    return NextResponse.json(result);
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The stage could not be changed.' }, { status: 500 });
  }
}
