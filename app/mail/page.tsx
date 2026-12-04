import WorkspaceApp from '@/components/workspace-app';
import { getDemoSession } from '@/lib/auth';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/**
 * BKM Mail.
 *
 * Guarded like every other workspace screen: no session, no mailbox. The
 * provider consent flow leaves and re-enters through /api/mail/oauth, so this
 * page never handles a token.
 */
export default async function MailPage() {
  const session = await getDemoSession();
  if (!session) redirect('/');
  // Render inside the full workspace shell so the mail screen has the same
  // navigation, session lock and check-in gate as every other view.
  return <WorkspaceApp initialView="mail" />;
}
