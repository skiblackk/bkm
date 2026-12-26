import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { convertLead } from '@/lib/leads';

const schema = z.object({
  templateId: z.string().uuid('Choose a service template.'),
  engagementName: z.string().trim().min(3, 'Give the engagement a name.').max(160),
  engagementDeadline: z.string().trim().min(8, 'A deadline is required.'),
  managerId: z.string().uuid().nullish(),
  partnerId: z.string().uuid().nullish(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_clients');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = schema.parse(await request.json());
    const result = await convertLead({
      leadId: id,
      templateId: body.templateId,
      engagementName: body.engagementName,
      engagementDeadline: body.engagementDeadline,
      managerId: body.managerId ?? null,
      partnerId: body.partnerId ?? null,
    }, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json(result);
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The lead could not be converted.' }, { status: 500 });
  }
}
