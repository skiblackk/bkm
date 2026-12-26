import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getEngagementChecklist, addDocumentRequest, markDocumentRequestReceived } from '@/lib/engagement-templates';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requirePermission('view_engagements');
    const { id } = await params;
    const checklist = await getEngagementChecklist(id);
    return NextResponse.json(checklist);
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The checklist could not be loaded.' }, { status: 500 });
  }
}

const addSchema = z.object({ description: z.string().trim().min(2).max(200), required: z.boolean().default(true) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagements');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const { id } = await params;
    const body = addSchema.parse(await request.json());
    const item = await addDocumentRequest(id, body.description, body.required);
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The checklist item could not be added.' }, { status: 500 });
  }
}

const receiveSchema = z.object({ itemId: z.string().min(1), documentId: z.string().nullish() });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('manage_engagements');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    await params; // engagement id is the route scope; the item carries the action
    const body = receiveSchema.parse(await request.json());
    const item = await markDocumentRequestReceived(body.itemId, body.documentId ?? null, { id: session.staffId, name: session.name, role: session.role });
    return NextResponse.json({ item });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The checklist item could not be marked received.' }, { status: 500 });
  }
}
