import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { triageMessage } from '@/lib/mail/assistant';
import { sendPushToProfile } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY verification endpoint. Takes a message the way Gmail would deliver
// it, runs the production triage prompt on it, then performs exactly the two
// delivery writes the sweep performs — the notifications row and the web push.
// Removed after the check.
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) {
    return NextResponse.json({ error: 'no' }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    subject?: string; from?: string; fromName?: string; text?: string; profileId?: string;
  };

  const verdict = await triageMessage({
    subject: body.subject?.trim() || '(no subject)',
    fromName: body.fromName ?? null,
    fromAddress: body.from ?? null,
    body: body.text ?? '',
  });

  const profileId = body.profileId ?? '757b7b77-30ce-4c99-8ee0-4900b5555615';
  let notificationId: string | null = null;
  let pushSent = 0;

  if (verdict.needsReply && admin) {
    const { data } = await admin.from('notifications').insert({
      recipient_id: profileId,
      category: 'mail_reply_needed',
      priority: verdict.priority === 'Urgent' ? 'high' : 'normal',
      title: `${body.fromName ?? body.from ?? 'New mail'} — reply needed`,
      body: verdict.summary.slice(0, 500),
      link_path: '/mail',
      related_type: 'mail',
      related_id: 'probe-' + Date.now(),
      dedupe_key: 'probe-' + Date.now(),
    }).select('id').maybeSingle();
    notificationId = data?.id ?? null;

    const push = await sendPushToProfile(profileId, {
      title: `${body.fromName ?? 'New mail'} · reply needed`,
      body: verdict.summary,
      linkPath: '/mail',
      tag: 'probe-' + Date.now(),
      category: 'mail_reply_needed',
    }).catch(() => ({ sent: 0, reason: 'failed' }));
    pushSent = push.sent ?? 0;
  }

  return NextResponse.json({ verdict, notificationId, pushSent });
}
