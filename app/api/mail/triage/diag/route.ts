import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY. Runs candidate Gmail queries and reports how much each one matches,
// so the wide scope can be chosen from evidence rather than from the docs.
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) return NextResponse.json({ error: 'no' }, { status: 401 });
  if (!admin) return NextResponse.json({ error: 'no admin' }, { status: 500 });

  const { data: connection } = await admin.from('mail_connections').select('id, profile_id').limit(1).maybeSingle();
  if (!connection) return NextResponse.json({ error: 'no connection' }, { status: 404 });
  const token = await getAccessToken(connection.profile_id, connection.id, { request: new Request('https://internal/diag') });
  if (!token.ok) return NextResponse.json({ error: 'token' }, { status: 500 });

  const candidates = [
    'in:anywhere not in:chats -in:sent -in:drafts',
    'in:anywhere -in:chats -in:sent -in:drafts',
    '-in:chats -in:sent -in:drafts',
    '-in:chats -in:sent -in:drafts -in:trash -in:spam',
    '-in:chats -in:sent -in:drafts in:spam',
    '-in:chats -in:sent -in:drafts in:trash',
    'in:inbox OR in:spam OR in:trash OR in:archive',
    'label:inbox OR label:spam OR label:trash OR label:archive',
  ];

  const results = [];
  for (const q of candidates) {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token.accessToken}` } });
    const body = await res.json().catch(() => ({}));
    results.push({
      q,
      status: res.status,
      total: body.resultSizeEstimate ?? null,
      ids: (body.messages ?? []).length,
      error: body.error?.message?.slice(0, 90) ?? null,
    });
  }
  return NextResponse.json({ results });
}
