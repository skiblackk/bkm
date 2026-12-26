import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { setClientObligation, listClientObligations } from '@/lib/compliance';

export const dynamic = 'force-dynamic';

const setSchema = z.object({
  clientId: z.string().min(1),
  obligationTypeId: z.string().min(1),
  assigneeId: z.string().min(1).nullable().optional(),
  notes: z.string().max(1000).default(''),
  active: z.boolean().default(true),
  frequencyOverride: z.enum(['monthly', 'quarterly', 'annual', 'one-off']).nullable().optional(),
  dueDayOverride: z.number().int().min(1).max(31).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const session = await requirePermission('view_compliance');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const clientId = new URL(request.url).searchParams.get('clientId');
    if (!clientId) return NextResponse.json({ error: 'A clientId query parameter is required.' }, { status: 400 });
    const obligations = await listClientObligations(clientId);
    return NextResponse.json({ obligations });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Client obligations could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_compliance');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = setSchema.parse(await request.json());
    const actor = { id: session.staffId, name: session.name, role: session.role };
    const obligation = await setClientObligation(body, actor);
    return NextResponse.json({ obligation }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The client obligation could not be saved.' }, { status: 500 });
  }
}
