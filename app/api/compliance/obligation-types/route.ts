import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { recordAudit } from '@/lib/data-access';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.enum(['tax', 'payroll', 'statutory', 'audit', 'sector']),
  frequency: z.enum(['monthly', 'quarterly', 'annual', 'one-off']),
  default_due_day: z.number().int().min(1).max(31),
  default_due_month: z.number().int().min(1).max(12).nullable().optional(),
  default_due_rule: z.string().max(400).default(''),
  requires_proof: z.boolean().default(false),
  active: z.boolean().default(true),
  verify_note: z.string().max(400).default('verify against current regulations'),
});

const updateSchema = createSchema.partial().extend({ id: z.string().min(1) });

export async function GET(request: Request) {
  try {
    const session = await requirePermission('view_compliance');
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Compliance storage is unavailable.' }, { status: 503 });
    const activeOnly = new URL(request.url).searchParams.get('active') === 'true';
    let query = admin.from('obligation_types').select('*').order('category', { ascending: true }).order('name', { ascending: true });
    if (activeOnly) query = query.eq('active', true);
    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 503 });
    return NextResponse.json({ obligationTypes: data ?? [] });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Obligation types could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('manage_obligation_types');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = createSchema.parse(await request.json());
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Compliance storage is unavailable.' }, { status: 503 });
    const { data, error } = await admin.from('obligation_types').insert({
      name: body.name.trim(),
      category: body.category,
      frequency: body.frequency,
      default_due_day: body.default_due_day,
      default_due_month: body.default_due_month ?? null,
      default_due_rule: body.default_due_rule,
      requires_proof: body.requires_proof,
      active: body.active,
      verify_note: body.verify_note,
    }).select('*').single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await recordAudit({
      actorId: session.staffId,
      actorName: session.name,
      actorRole: session.role,
      action: 'obligation_type_created',
      targetType: 'obligation_type',
      targetId: String(data.id),
      detail: `Created obligation type "${body.name}".`,
      severity: 'change',
    }).catch(() => undefined);
    return NextResponse.json({ obligationType: data }, { status: 201 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The obligation type could not be created.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requirePermission('manage_obligation_types');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = updateSchema.parse(await request.json());
    const id = body.id ?? '';
    if (!id) return NextResponse.json({ error: 'An obligation type id is required.' }, { status: 400 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Compliance storage is unavailable.' }, { status: 503 });
    const { data, error } = await admin.from('obligation_types').update({
      ...(body.name !== undefined ? { name: body.name.trim() } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.frequency !== undefined ? { frequency: body.frequency } : {}),
      ...(body.default_due_day !== undefined ? { default_due_day: body.default_due_day } : {}),
      ...(body.default_due_month !== undefined ? { default_due_month: body.default_due_month } : {}),
      ...(body.default_due_rule !== undefined ? { default_due_rule: body.default_due_rule } : {}),
      ...(body.requires_proof !== undefined ? { requires_proof: body.requires_proof } : {}),
      ...(body.active !== undefined ? { active: body.active } : {}),
      ...(body.verify_note !== undefined ? { verify_note: body.verify_note } : {}),
      updated_at: new Date().toISOString(),
    }).eq('id', id).select('*').single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await recordAudit({
      actorId: session.staffId,
      actorName: session.name,
      actorRole: session.role,
      action: 'obligation_type_updated',
      targetType: 'obligation_type',
      targetId: id,
      detail: `Updated obligation type "${data.name}".`,
      severity: 'change',
    }).catch(() => undefined);
    return NextResponse.json({ obligationType: data });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The obligation type could not be updated.' }, { status: 500 });
  }
}
