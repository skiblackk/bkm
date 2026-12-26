import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { addReviewNote } from '@/lib/engagement-templates';

const schema = z.object({ note: z.string().trim().min(3, 'Say what you need to record.').max(4000) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('view_engagements');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const note = await addReviewNote(id, body.note, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ note }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The review note could not be saved.' }, { status: 500 });
  }
}
