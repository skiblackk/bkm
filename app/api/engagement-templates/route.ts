import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { listTemplates, createTemplate } from '@/lib/engagement-templates';

const createSchema = z.object({
  serviceType: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
  defaultTasks: z.array(z.string().trim().min(1)).default([]),
  defaultDocumentRequestItems: z.array(z.object({ description: z.string().trim().min(1), required: z.boolean() })).default([]),
  defaultPlannedHours: z.number().int().min(0).max(10000).default(0),
  defaultStages: z.array(z.string().trim().min(1)).default(['not_started', 'in_progress', 'in_review', 'partner_signoff', 'completed']),
});

export async function GET(request: Request) {
  try {
    await requirePermission('view_engagements');
    const includeInactive = new URL(request.url).searchParams.get('includeInactive') === '1';
    const templates = await listTemplates(includeInactive);
    return NextResponse.json({ templates });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Templates could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_engagement_templates');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = createSchema.parse(await request.json());
    const template = await createTemplate(body, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ template }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The template could not be created.' }, { status: 500 });
  }
}
