import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { updateTemplate, deleteTemplate } from '@/lib/engagement-templates';

const updateSchema = z.object({
  serviceType: z.string().trim().min(2).max(60).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  defaultTasks: z.array(z.string().trim().min(1)).optional(),
  defaultDocumentRequestItems: z.array(z.object({ description: z.string().trim().min(1), required: z.boolean() })).optional(),
  defaultPlannedHours: z.number().int().min(0).max(10000).optional(),
  defaultStages: z.array(z.string().trim().min(1)).optional(),
  active: z.boolean().optional(),
});

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagement_templates');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = updateSchema.parse(await request.json());
    const template = await updateTemplate(id, body, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ template });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The template could not be updated.' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagement_templates');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const result = await deleteTemplate(id, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json(result);
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The template could not be deleted.' }, { status: 500 });
  }
}
