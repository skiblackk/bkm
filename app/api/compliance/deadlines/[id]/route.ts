import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { markDeadlineFiled } from '@/lib/compliance';

export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  status: z.enum(['filed', 'acknowledgement_saved', 'paid', 'waived']),
  proofDocumentId: z.string().min(1).nullable().optional(),
});

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_compliance');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = patchSchema.parse(await request.json());
    const { id } = await params;
    const actor = { id: session.staffId, name: session.name, role: session.role };
    const deadline = await markDeadlineFiled(id, body.status, body.proofDocumentId ?? null, actor);
    return NextResponse.json({ deadline });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The deadline could not be updated.' }, { status: 500 });
  }
}
