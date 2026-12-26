import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { listLeads, createLead, LEAD_STAGES, type LeadStage } from '@/lib/leads';

const createSchema = z.object({
  name: z.string().trim().min(2, 'A name is required.').max(160),
  company: z.string().trim().max(160).optional(),
  email: z.string().trim().email('A valid email is required.').max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  source: z.string().trim().max(40).optional(),
  message: z.string().trim().max(4000).optional(),
});

export async function GET(request: Request) {
  try {
    await requirePermission('manage_clients');
    const url = new URL(request.url);
    const stage = url.searchParams.get('stage') as LeadStage | null;
    const ownerId = url.searchParams.get('ownerId') ?? undefined;
    const leads = await listLeads({ stage: stage && LEAD_STAGES.includes(stage) ? stage : undefined, ownerId });
    return NextResponse.json({ leads, stages: LEAD_STAGES });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Leads could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_clients');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = createSchema.parse(await request.json());
    const lead = await createLead({ ...body, ownerId: session.staffId }, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ lead }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The lead could not be created.' }, { status: 500 });
  }
}
