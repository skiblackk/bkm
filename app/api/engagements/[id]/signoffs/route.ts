import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { recordSignoff } from '@/lib/engagement-templates';

const schema = z.object({
  preparerId: z.string().uuid().nullish(),
  reviewerId: z.string().uuid().nullish(),
  partnerId: z.string().uuid().nullish(),
  note: z.string().max(2000).default(''),
  cleared: z.boolean().default(false),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagements');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const signoff = await recordSignoff({ engagementId: id, ...body }, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ signoff }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The sign-off could not be recorded.' }, { status: 500 });
  }
}
