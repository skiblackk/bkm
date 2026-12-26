import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { updateLeadStage } from '@/lib/leads';

const schema = z.object({ stage: z.enum(['new', 'call_booked', 'proposal_sent', 'won', 'lost']) });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_clients');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const lead = await updateLeadStage(id, body.stage, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ lead });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The lead could not be updated.' }, { status: 500 });
  }
}
