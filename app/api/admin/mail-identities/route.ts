import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';

/**
 * Which identities a connected mailbox is allowed to send as.
 *
 * Gmail will only accept a From address that the account has verified as a
 * "send as" alias. This route asks the provider directly, so the answer is not
 * a guess: either there is a professional address available to send from, or
 * there is not and the only option is the mailbox's own address.
 *
 * Read-only. Administrator only. It does not change any setting on the account.
 */
export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!session.isAdmin) return NextResponse.json({ error: 'Administrators only.' }, { status: 403 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The database is not configured.' }, { status: 503 });

  const { data: connections } = await admin
    .from('mail_connections')
    .select('id, profile_id, email_address, status')
    .eq('status', 'connected');

  const results: Array<Record<string, unknown>> = [];
  for (const connection of connections ?? []) {
    const token = await getAccessToken(String(connection.profile_id), String(connection.id));
    if (!token.ok) {
      results.push({ email: connection.email_address, error: token.message });
      continue;
    }
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs`, {
      headers: { Authorization: `Bearer ${token.accessToken}` },
    });
    if (!response.ok) {
      results.push({ email: connection.email_address, error: `provider returned ${response.status}` });
      continue;
    }
    const payload = await response.json() as { sendAs?: Array<Record<string, unknown>> };
    results.push({
      email: connection.email_address,
      aliases: (payload.sendAs ?? []).map((entry) => ({
        address: entry.sendAsEmail,
        name: entry.displayName,
        verified: entry.verificationStatus === 'accepted',
        isDefault: Boolean(entry.isDefault),
      })),
    });
  }

  return NextResponse.json({ connections: results });
}
