import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { runTriageSweep } from '@/lib/mail/triage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY. Clears the triage version so the next sweep does a full read
// regardless of Gmail's history id. Exists to prove the notification chain
// against a controlled message; removed once verified.
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) {
    return NextResponse.json({ error: 'no' }, { status: 401 });
  }
  if (admin) await admin.from('mail_sync_state').update({ triage_version: null }).not('connection_id', 'is', null);
  const result = await runTriageSweep();
  return NextResponse.json(result);
}
