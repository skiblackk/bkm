import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { getConnection } from '@/lib/mail/connections';
import { runTriageSweep } from '@/lib/mail/triage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/mail/triage/catch-up
 *
 * Read this mailbox now.
 *
 * The scheduled sweep is the thing that notices mail, and on 9 December it was
 * not running between 19:55 and 06:00. Nothing on the screen could be pressed to
 * fix that, so a work email sat unread for four hours and the only symptom was
 * silence — which is indistinguishable from "no mail".
 *
 * This runs the same sweep, against the caller's own connection only, bypassing
 * the cheap unchanged-mailbox check. It is not a second implementation: a manual
 * catch-up that behaved differently from the background one would be a new way
 * to be wrong.
 */
export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!hasPermission(session, 'read_own_mail')) {
    return NextResponse.json({ error: 'Mail access is required.' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({})) as { connectionId?: string };
  const connectionId = String(body.connectionId ?? '').trim();
  if (!connectionId) return NextResponse.json({ error: 'Which mailbox?' }, { status: 400 });

  // Ownership: getConnection filters by profile, so somebody else's connection
  // id simply does not resolve. A catch-up must never read another person's mail.
  const connection = session.staffId ? await getConnection(session.staffId, connectionId) : null;
  if (!connection) return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });

  try {
    const result = await runTriageSweep({ connectionId, force: true });
    const read = result.triaged + result.skippedBulk;
    return NextResponse.json({
      ...result,
      found: read,
      message: read > 0
        ? `Read ${read} message${read === 1 ? '' : 's'} just now. ${result.notified} needed you${result.notified === 1 ? '' : ''}.`
        : 'Nothing new to read.',
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The catch-up could not run.' },
      { status: 500 },
    );
  }
}
