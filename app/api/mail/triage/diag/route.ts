import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY. Does the candidate wide query actually reach Spam and Trash?
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) return NextResponse.json({ error: 'no' }, { status: 401 });
  if (!admin) return NextResponse.json({ error: 'no admin' }, { status: 500 });

  const { data: connection } = await admin.from('mail_connections').select('id, profile_id').limit(1).maybeSingle();
  if (!connection) return NextResponse.json({ error: 'no connection' }, { status: 404 });
  const token = await getAccessToken(connection.profile_id, connection.id, { request: new Request('https://internal/diag') });
  if (!token.ok) return NextResponse.json({ error: 'token' }, { status: 500 });

  const search = async (q: string, n = 25) => {
    const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${n}&q=${encodeURIComponent(q)}`,
      { headers: { Authorization: `Bearer ${token.accessToken}` } });
    const body = await res.json().catch(() => ({}));
    return (body.messages ?? []).map((m: { id: string }) => m.id as string);
  };
  const labelsOf = async (id: string) => {
    const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject`,
      { headers: { Authorization: `Bearer ${token.accessToken}` } });
    const b = await res.json().catch(() => ({}));
    const subject = (b.payload?.headers ?? []).find((h: { name: string }) => h.name === 'Subject')?.value ?? '(no subject)';
    return { labels: (b.labelIds ?? []) as string[], subject: String(subject).slice(0, 40) };
  };

  const spam = await search('in:spam');
  const trash = await search('in:trash');
  const wide = await search('in:anywhere -in:chats -in:sent -in:drafts');

  return NextResponse.json({
    spamCount: spam.length,
    trashCount: trash.length,
    wideCount: wide.length,
    spamReachableFromWide: spam.filter((id: string) => wide.includes(id)).length,
    trashReachableFromWide: trash.filter((id: string) => wide.includes(id)).length,
    spamSample: await Promise.all(spam.slice(0, 4).map(labelsOf)),
    trashSample: await Promise.all(trash.slice(0, 3).map(labelsOf)),
  });
}
