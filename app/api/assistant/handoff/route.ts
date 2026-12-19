import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { hasPermission, requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { listConnections } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { createDraft, validAddress } from '@/lib/mail/gmail';
import { makeProposalWord } from '@/lib/assistant-document-export';
import { enqueueWorkMailHandoff, processNextWorkMailHandoff } from '@/lib/ai/handoff-queue';
import { HandoffPayloadSchema } from '@/lib/ai/schemas';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { sendPushToProfile } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function clean(value: unknown, max: number) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }

/** Create an unsent Mail draft from an explicitly reviewed Work document. */
export async function POST(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    if (!hasPermission(session, 'read_own_mail')) return NextResponse.json({ error: 'Mail access is required to create a draft.' }, { status: 403 });
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff profile.' }, { status: 409 });
    const body = await request.json().catch(() => ({}));
    const recipientName = clean(body.recipientName, 160);
    const recipientOrg = clean(body.recipientOrganisation, 200);
    const recipientEmail = clean(body.recipientEmail, 254);
    const title = clean(body.title, 240);
    const documentType = clean(body.documentType, 80);
    const documentBody = clean(body.documentBody, 180_000);
    const instruction = clean(body.instruction, 2000);
    if (!recipientName || !recipientEmail || !title || !documentBody) return NextResponse.json({ error: 'Add the recipient name and email, document title, and document content first.' }, { status: 400 });
    if (!validAddress(recipientEmail)) return NextResponse.json({ error: 'Enter a valid recipient email address.' }, { status: 400 });
    const connections = await listConnections(session.staffId);
    const own = connections.find((connection) => connection.profileId === session.staffId && connection.mailboxSlot === 'personal' && connection.status === 'connected');
    if (!own) return NextResponse.json({ error: 'Connect your personal Mail account before creating a Work handoff draft.' }, { status: 409 });
    if ([own.emailAddress, session.email].some((address) => address?.toLowerCase() === recipientEmail.toLowerCase())) return NextResponse.json({ error: 'That recipient address is your own account. Choose the actual client recipient so the assistant does not create a self-addressed email.' }, { status: 400 });
    if (own.provider !== 'google') return NextResponse.json({ error: 'Work handoff drafts are not yet supported for this Mail provider.' }, { status: 501 });
    const documentId = randomUUID();
    const payload = HandoffPayloadSchema.parse({
      documentId,
      documentType: documentType || 'Work document',
      title,
      recipient: { name: recipientName, organisation: recipientOrg, email: recipientEmail },
      emailContent: { subject: title, keyPoints: [`Please find the attached ${documentType || 'document'}: ${title}.`], requestedActions: instruction ? [instruction] : [] },
      documentBody,
      attachment: { name: `${title}.docx`, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', storageRef: documentId },
      initiatedBy: session.staffId,
      senderEmail: own.emailAddress,
      instruction,
    });
    const queued = await enqueueWorkMailHandoff(payload);

    const result = await processNextWorkMailHandoff(async (item) => {
      if (item.initiatedBy !== session.staffId || item.documentId !== documentId) throw new Error('Handoff ownership check failed.');
      if (own.provider !== 'google') throw new Error('Draft creation for this mailbox provider is not available yet.');
      const token = await getAccessToken(session.staffId!, own.id, { request });
      if (!token.ok) throw new Error(token.message);
      const docx = await makeProposalWord(item.documentBody);
      const greeting = item.recipient.name ? `Dear ${item.recipient.name},` : 'Hello,';
      const bodyText = [greeting, '', `Please find attached ${item.title}.`, item.instruction ? `\n${item.instruction}` : '', '', 'Please review the attached document and let us know if you would like any changes or have questions.', '', 'Kind regards,', session.name, 'Benkim Associates'].filter(Boolean).join('\n');
      const draft = await createDraft({
        provider: own.provider,
        accessToken: token.accessToken,
        from: { name: session.name, address: own.emailAddress },
        message: {
          to: [item.recipient.email],
          subject: item.emailContent.subject || item.title,
          text: bodyText,
          attachments: [{ filename: `${item.title.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 100) || 'BKM-document'}.docx`, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: docx }],
        },
      });
      return { mailDraftId: draft.draftId };
    }, session.staffId, queued.handoffId);
    if (result.processed && result.status === 'completed') {
      const admin = createSupabaseAdminClient();
      if (admin) {
        await admin.from('notifications').insert({
          recipient_id: session.staffId,
          category: 'mail_draft_ready',
          priority: 'normal',
          title: `Work document draft ready — ${recipientName}`.slice(0, 160),
          body: `${documentType || 'Work document'} “${title}” was added as an unsent Mail draft with its document attached. Review it before sending.`,
          link_path: '/mail',
          related_type: 'mail',
          dedupe_key: `work-mail-handoff-${queued.handoffId}`,
        }).then(({ error }) => { if (error) console.error('Could not notify staff about Work-to-Mail draft:', error.message); });
      }
      await sendPushToProfile(session.staffId, { title: 'Work document draft ready', body: `An unsent Mail draft for ${recipientName} is ready for your review.`, linkPath: '/mail', tag: `work-mail-handoff-${queued.handoffId}`, category: 'mail_draft_ready' }).catch(() => undefined);
      return NextResponse.json({ handoffId: queued.handoffId, mailDraftId: result.mailDraftId, status: 'draft_created', sent: false, message: `Mail draft created for ${recipientName}. It is unsent and ready for your review in Mail Drafts.` });
    }
    if (result.processed && result.status === 'retrying') return NextResponse.json({ handoffId: queued.handoffId, status: 'pending', sent: false, message: 'The handoff is queued for retry. No email was sent.' }, { status: 202 });
    return NextResponse.json({ handoffId: queued.handoffId, status: 'pending', sent: false, message: 'The handoff is queued. No email was sent.' }, { status: 202 });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    const message = error instanceof Error ? error.message : 'Could not create the Mail handoff.';
    return NextResponse.json({ error: message, sent: false }, { status: 400 });
  }
}
