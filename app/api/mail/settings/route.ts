import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET/POST /api/mail/settings
 *
 * The assistant's behaviour, per person. Everything here is their own choice,
 * and the one that matters most — the automatic out-of-office reply — is off
 * until they turn it on. A feature that emails clients on your behalf should
 * never be something you discover you had.
 */
const DEFAULTS = {
  notify_needs_reply: true,
  notify_all_mail: false,
  auto_draft: false,
  out_of_office_enabled: false,
  out_of_office_message: null as string | null,
};

export async function GET() {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ settings: DEFAULTS });

    const { data } = await admin.from('mail_assistant_settings').select('*').eq('profile_id', session.staffId).maybeSingle();
    return NextResponse.json({
      settings: {
        notify_needs_reply: data?.notify_needs_reply ?? DEFAULTS.notify_needs_reply,
        notify_all_mail: data?.notify_all_mail ?? DEFAULTS.notify_all_mail,
        auto_draft: data?.auto_draft ?? DEFAULTS.auto_draft,
        out_of_office_enabled: data?.out_of_office_enabled ?? DEFAULTS.out_of_office_enabled,
        out_of_office_message: data?.out_of_office_message ?? null,
      },
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Settings could not be read.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'The database is not configured.' }, { status: 503 });

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = { profile_id: session.staffId, updated_at: new Date().toISOString() };

    for (const key of ['notify_needs_reply', 'notify_all_mail', 'auto_draft', 'out_of_office_enabled'] as const) {
      if (typeof body[key] === 'boolean') patch[key] = body[key];
    }
    if (typeof body.out_of_office_message === 'string') {
      // Bounded: this text is sent to clients automatically, so a runaway paste
      // should be refused here rather than discovered in somebody's inbox.
      patch.out_of_office_message = body.out_of_office_message.slice(0, 1200) || null;
    }

    const { error } = await admin.from('mail_assistant_settings').upsert(patch, { onConflict: 'profile_id' });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ saved: true });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Settings could not be saved.' }, { status: 500 });
  }
}
