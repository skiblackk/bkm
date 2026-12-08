import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';
import { listMessages } from '@/lib/mail/gmail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) return NextResponse.json({ error: 'no' }, { status: 401 });
  if (!admin) return NextResponse.json({ error: 'no admin' }, { status: 500 });

  const { data: connection } = await admin.from('mail_connections').select('id, profile_id, email_address').limit(1).maybeSingle();
  if (!connection) return NextResponse.json({ error: 'no connection' }, { status: 404 });

  const token = await getAccessToken(connection.profile_id, connection.id, { request: new Request('https://internal/diag') });
  if (!token.ok) return NextResponse.json({ error: 'token', detail: token }, { status: 500 });

  const out: Record<string, unknown> = {};
  for (const folder of ['inbox', 'wide'] as const) {
    const page = await listMessages({ provider: 'google', accessToken: token.accessToken, folder, maxResults: 25 });
    out[folder] = {
      count: page.messages.length,
      messages: page.messages.map((m) => ({
        subject: m.subject,
        from: m.fromAddress,
        where: (m.labels ?? []).filter((l) => ['INBOX', 'SENT', 'SPAM', 'TRASH', 'DRAFT', 'UNREAD'].includes(l)),
        date: m.internalDate,
      })),
    };
  }
  return NextResponse.json(out);
}
