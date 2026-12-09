import { getAttachment } from '@/lib/mail/gmail';
import { parseDocument } from '@/lib/document-parser';

/**
 * Reading what is attached to an email.
 *
 * An invoice, a bank statement, a signed engagement letter: the part of an email
 * that actually needs a decision is usually the part in the attachment. Summarising
 * only the covering line — "please find attached" — tells the reader nothing they
 * could not see in the list.
 *
 * Three rules, because this is the most sensitive code in the mail module.
 *
 * 1. NOTHING IS STORED. Bytes are fetched, parsed, turned into text and dropped.
 *    The database already promises it holds headers and snippets, never bodies
 *    (/privacy says so); an attachment is more revealing than a body, so it does
 *    not get to be the exception.
 *
 * 2. NOTHING IS SENT. Text goes into the model prompt and nowhere else. No file
 *    is written, no copy is kept for a "re-read later" button.
 *
 * 3. IT FAILS SMALL. An unreadable attachment is reported as unreadable and the
 *    summary still happens from the body. A scan of a printed invoice is extremely
 *    common and must not stop the assistant doing its job.
 */

/** Formats worth trying to read. Everything else is described, not parsed. */
const READABLE = new Set(['pdf', 'csv', 'txt', 'tsv', 'md', 'xlsx', 'xls', 'xlsm', 'docx']);

export type AttachmentDigest = {
  filename: string;
  mimeType: string;
  size: number;
  kind: string;
  /** Text pulled out, trimmed to a budget. Empty when unreadable. */
  text: string;
  note: string;
};

const PER_FILE_CHARS = 6000;
const TOTAL_CHARS = 12000;

function extensionOf(filename: string): string {
  return (filename.toLowerCase().split('.').pop() ?? '').trim();
}

/** A filename or mime type we would try to open. Used by the UI to hint. */
export function isReadableAttachment(filename: string, mimeType: string): boolean {
  return READABLE.has(extensionOf(filename)) || mimeType === 'application/pdf';
}

/**
 * Fetch and read every attachment on a message.
 *
 * Sequential rather than parallel on purpose: a message with six attachments
 * firing six 10 MB downloads at once is how a 60-second function dies. The budget
 * is characters, not files, because that is what costs tokens.
 */
export async function readAttachments(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  messageId: string;
  attachments: Array<{ filename: string; mimeType: string; size: number; providerAttachmentId: string }>;
  /** Cap on how many files to open. The rest are listed by name only. */
  maxFiles?: number;
}): Promise<{ digests: AttachmentDigest[]; skipped: string[] }> {
  const maxFiles = Math.min(input.maxFiles ?? 3, 5);
  const digests: AttachmentDigest[] = [];
  const skipped: string[] = [];
  let spent = 0;

  for (const file of input.attachments) {
    const extension = extensionOf(file.filename);
    const readable = READABLE.has(extension) || file.mimeType === 'application/pdf';

    if (digests.length >= maxFiles) { skipped.push(`${file.filename} (more than ${maxFiles} attachments; this one was not opened)`); continue; }
    if (spent >= TOTAL_CHARS) { skipped.push(`${file.filename} (reading budget reached)`); continue; }
    if (!readable) {
      skipped.push(`${file.filename} (${file.mimeType || extension || 'unknown type'} — not a format the assistant reads)`);
      continue;
    }

    try {
      const { bytes } = await getAttachment({
        provider: input.provider,
        accessToken: input.accessToken,
        messageId: input.messageId,
        attachmentId: file.providerAttachmentId,
      });

      // Word documents have no parser in this app, so they are recognised and
      // turned into text with mammoth rather than skipped — a signed engagement
      // letter is exactly the kind of thing someone attaches.
      let text = '';
      let kind = extension;
      if (extension === 'docx') {
        const mammoth = await import('mammoth');
        const extracted = await mammoth.extractRawText({ buffer: bytes });
        text = String(extracted.value ?? '').replace(/\n{3,}/g, '\n\n');
      } else {
        const parsed = await parseDocument(file.filename, file.mimeType, bytes);
        text = parsed.text;
        kind = parsed.kind;
      }

      const trimmed = text.replace(/\u00a0/g, ' ').trim();
      if (!trimmed) {
        digests.push({
          filename: file.filename, mimeType: file.mimeType, size: file.size, kind,
          text: '', note: 'Opened, but no text could be read — probably a scan or an image.',
        });
        continue;
      }

      const budget = Math.min(PER_FILE_CHARS, TOTAL_CHARS - spent);
      const slice = trimmed.slice(0, budget);
      spent += slice.length;
      digests.push({
        filename: file.filename, mimeType: file.mimeType, size: file.size, kind,
        text: slice,
        note: trimmed.length > slice.length ? `first ${slice.length} of ${trimmed.length} characters` : 'complete text',
      });
    } catch (error) {
      // A failure to read one file is information, not an outage.
      digests.push({
        filename: file.filename, mimeType: file.mimeType, size: file.size, kind: extension,
        text: '',
        note: `Could not be read: ${error instanceof Error ? error.message.slice(0, 160) : 'unknown error'}`,
      });
    }
  }

  return { digests, skipped };
}

/** The block the model sees, or null when there is nothing to say. */
export function attachmentPrompt(digests: AttachmentDigest[], skipped: string[]): string | null {
  if (!digests.length && !skipped.length) return null;
  const parts: string[] = ['ATTACHMENTS ON THIS MESSAGE'];
  for (const file of digests) {
    parts.push(`--- ${file.filename} (${file.kind}, ${Math.max(1, Math.round(file.size / 1024))} KB, ${file.note}) ---`);
    parts.push(file.text || '(no readable text)');
  }
  if (skipped.length) {
    parts.push('NOT OPENED:');
    for (const line of skipped) parts.push(`- ${line}`);
  }
  return parts.join('\n');
}
