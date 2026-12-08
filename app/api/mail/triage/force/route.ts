import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { runTriageSweep } from '@/lib/mail/triage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY. Clears the stored history id so the sweep does a full read even
// though nothing has arrived since the last one. Used to prove the sweep against
// the live mailbox including Spam. Removed after the check.
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) return NextResponse.json({ error: 'no' }, { status: 401 });
  if (admin) await admin.from('mail_sync_state').update({ triage_version: null }).not('connection_id', 'is', null);
  return NextResponse.json(await runTriageSweep());
}
