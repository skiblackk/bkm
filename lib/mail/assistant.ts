/**
 * The mail assistant.
 *
 * Three jobs, deliberately separated by what they are allowed to change:
 *
 *   1. **Summarise** — reads a message and writes a short brief. Changes nothing.
 *   2. **Draft** — writes a reply or a proposal into the employee's own Drafts
 *      folder. Changes something reversible, visible in Gmail, and unsendable
 *      without a human opening it.
 *   3. **Never send.** There is no send function in this file, and no route
 *      exposes one to a model. Sending lives in the mail route, behind an
 *      explicit request from a signed-in employee, and is recorded against that
 *      employee's name.
 *
 * The distinction is not decoration. An assistant that can both write text and
 * send it will eventually send something nobody read. Splitting the capability
 * means the failure mode is a strange draft, not a strange email to a client.
 */

import { getAiProvider, resolveModel, chatCompletionsUrl } from '@/lib/ai-provider';

export type MailBrief = {
  /** One sentence an employee can act on. */
  summary: string;
  /** What the sender wants, in plain terms. Empty when it is informational. */
  requestedAction: string | null;
  /** Dates, amounts, references, deadlines quoted from the message. */
  keyFacts: string[];
  /** "Urgent" | "High" | "Normal" | "Low" */
  priority: 'Urgent' | 'High' | 'Normal' | 'Low';
  model: string;
};

export type DraftResult = {
  subject: string;
  /** Plain-text body, ready to become a MIME message. */
  text: string;
  html: string | null;
  model: string;
};

export class AssistantUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantUnavailable';
  }
}

/** Keeps a long thread from consuming the whole context window. */
function trim(value: string, limit: number): string {
  const clean = (value ?? '').replace(/\r\n/g, '\n').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}\n\n[...truncated]` : clean;
}

/**
 * One call to the model, returning parsed JSON.
 *
 * Every prompt here asks for the same shape of strict JSON and then repairs the
 * two things models actually get wrong: a fenced code block around the JSON, and
 * a trailing comma. Anything else throws, because silently accepting malformed
 * output would put invented text in front of an employee as if it were fact.
 */
async function askJson<T>(input: {
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<{ data: T; model: string }> {
  const provider = getAiProvider();
  if (!provider) {
    throw new AssistantUnavailable(
      'No AI provider is configured on this deployment, so the assistant cannot run. An administrator needs to set GROQ_API_KEY.',
    );
  }
  const model = await resolveModel(provider);
  const response = await fetch(chatCompletionsUrl(provider.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify({
      model,
      // Generous: gpt-oss spends part of the budget on hidden reasoning tokens,
      // and a small cap returns an empty string rather than a short answer.
      max_completion_tokens: input.maxTokens ?? 1200,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
      response_format: { type: 'json_object' },
    }),
    cache: 'no-store',
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`The AI model (${model}) returned HTTP ${response.status}. ${detail.slice(0, 200)}`);
  }

  const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const raw = payload.choices?.[0]?.message?.content?.trim();
  if (!raw) throw new Error('The AI model returned an empty response.');

  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();

  let parsed: T;
  try {
    parsed = JSON.parse(cleaned) as T;
  } catch {
    throw new Error('The AI model returned a response that could not be read as JSON. Try again.');
  }
  return { data: parsed, model };
}

/**
 * Summarises one message.
 *
 * The instruction that matters most is the one forbidding inference: a summary
 * that invents a deadline is worse than no summary, because the employee will
 * act on it. Every field is required to come from the text.
 */
export async function summariseMessage(input: {
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  receivedAt: string | null;
  body: string;
  /**
   * Text read out of the message's attachments, already formatted with a
   * per-file header. Null when there were none, or none could be read.
   */
  attachments?: string | null;
}): Promise<MailBrief> {
  const { data, model } = await askJson<Omit<MailBrief, 'model'>>({
    system: [
      'You summarise business email for a Kenyan audit and advisory firm.',
      'Answer from the message text and any attachments ONLY. If a detail is not written in either, do not state it.',
      'Never invent dates, amounts, names, reference numbers or deadlines.',
      'When an attachment is included, it usually carries the substance: an invoice number, an amount,',
      'a period covered, a signature. Prefer the attachment for facts and say which file they came from.',
      'If an attachment could not be read, say so in the summary rather than implying it was examined.',
      'Return JSON only, with exactly these keys: summary (string, one sentence, max 30 words),',
      'requestedAction (string or null — what the sender wants the reader to do, or null if informational),',
      'keyFacts (array of strings, max 5 — dates, amounts, references, deadlines quoted from the message;',
      'empty array if there are none), priority (one of "Urgent", "High", "Normal", "Low").',
      'Priority reflects what the message actually says and its deadline, not the sender\'s tone.',
      'Write plainly. No markdown, no asterisks, no bullet characters.',
    ].join(' '),
    user: [
      `From: ${input.fromName ?? ''} <${input.fromAddress ?? 'unknown'}>`,
      `Subject: ${input.subject ?? '(no subject)'}`,
      `Received: ${input.receivedAt ?? 'unknown'}`,
      '',
      trim(input.body, 4000),
      ...(input.attachments ? ['', trim(input.attachments, 12000)] : []),
    ].join('\n'),
    maxTokens: 900,
  });

  return {
    summary: String(data.summary ?? '').trim() || 'No summary could be produced for this message.',
    requestedAction: data.requestedAction ? String(data.requestedAction).trim() : null,
    keyFacts: Array.isArray(data.keyFacts) ? data.keyFacts.map(String).slice(0, 5) : [],
    priority: (['Urgent', 'High', 'Normal', 'Low'] as const).includes(data.priority) ? data.priority : 'Normal',
    model,
  };
}

/**
 * Writes a reply or proposal.
 *
 * Given the thread, a goal, and the firm's voice. The output is text for a
 * draft — never addressed to a real recipient by this function, and never sent.
 */
export async function draftReply(input: {
  /** The thread being answered, oldest first, already trimmed. */
  thread: Array<{ from: string; to: string; subject: string | null; date: string | null; body: string }>;
  /** What the employee wants the message to achieve. */
  goal: string;
  /** "reply" continues a thread; "proposal" writes a fresh outbound document. */
  kind: 'reply' | 'proposal';
  senderName: string;
  senderRole: string;
}): Promise<DraftResult> {
  const threadText = input.thread
    .slice(-6)
    .map((entry) =>
      [
        `--- ${entry.date ?? ''} ---`,
        `From: ${entry.from}`,
        `To: ${entry.to}`,
        `Subject: ${entry.subject ?? '(no subject)'}`,
        '',
        trim(entry.body, 2500),
      ].join('\n'),
    )
    .join('\n\n');

  const { data, model } = await askJson<{ subject: string; body: string }>({
    system: [
      `You draft email for ${input.senderName} (${input.senderRole}) at BenKim Associates,`,
      'an audit, tax and advisory firm in Nairobi, Kenya.',
      'Write in British English, in a plain professional register: courteous, direct, no flattery, no filler.',
      'Do not invent facts, figures, dates, fees, references or commitments. If the goal needs a fact that is',
      'not in the thread, refer to it as something to be confirmed rather than making one up.',
      'Use a greeting and a sign-off. Address the recipient by the name in the thread if one appears.',
      /* A model asked to sign a message will happily write "[Your Name]" and
       * consider the job done. A draft that goes out with a placeholder in the
       * signature is worse than no draft, because it is the kind of thing a
       * person sends without re-reading. The name and role are facts we hold;
       * they go in the prompt and they are checked for afterwards. */
      `Sign off as ${input.senderName}, ${input.senderRole}, BenKim Associates. Never use a placeholder such as`,
      '"[Your Name]", "[Name]" or "XX" anywhere in the message — write the real name or leave the signature to one line.',
      'Return JSON only with keys: subject (string) and body (string, plain text with real line breaks,',
      'no markdown, no asterisks, no bullet characters).',
      input.kind === 'proposal'
        ? 'This is a proposal or a new outbound message, not a reply. Make the subject fit a fresh message.'
        : 'This is a reply within an existing thread.',
    ].join(' '),
    user: [
      `The employee wants this message to: ${input.goal}`,
      '',
      'The thread so far:',
      threadText || '(this is a new message with no prior thread)',
    ].join('\n'),
    maxTokens: 1600,
  });

  let text = String(data.body ?? '').trim();
  if (!text) throw new Error('The AI model returned an empty draft.');

  /* Enforce the signature in code, not by asking politely.
   *
   * The first draft this feature produced for a real user ended "Kind regards,
   * [Your Name], BenKim Associates". A prompt that forbids placeholders reduces
   * the chance; only a substitution removes it. The name is known, so anything
   * still shaped like a placeholder is replaced with it and the remaining
   * variants are collapsed.
   */
  if (input.senderName) {
    const placeholders = /\[\s*(your\s*)?name\s*\]|\{\{\s*(your\s*)?name\s*\}\}|\byour\s+name\b(?=\s*[,.]?\s*$)/gi;
    if (placeholders.test(text)) {
      text = text
        .replace(/\[\s*(your\s*)?name\s*\]/gi, input.senderName)
        .replace(/\{\{\s*(your\s*)?name\s*\}\}/gi, input.senderName);
    }
    // "[Company]" and similar empty brackets are never acceptable in an outgoing
    // message either; the firm's name is not in question.
    text = text.replace(/\[\s*(your\s*)?(company|firm|organisation|organization)\s*\]/gi, 'BenKim Associates');
  }

  // A plain-text body is the deliverable. HTML is generated from it by escaping
  // and keeping line breaks, so the two parts can never disagree — no second
  // model call, no chance of the HTML saying something the text does not.
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937">${text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\n{2,}/)
    .map((paragraph) => `<p style="margin:0 0 12px">${paragraph.replace(/\n/g, '<br />')}</p>`)
    .join('')}</div>`;

  return {
    subject: String(data.subject ?? input.thread[input.thread.length - 1]?.subject ?? 'Message from BKM').trim(),
    text,
    html,
    model,
  };
}

/* ------------------------------------------------------------------------- *
 * Triage: does this message need a reply?
 *
 * The employee's ask was specific — "identify emails that need replies and ones
 * that don't, eg an email from spotify about an ad". So this is a decision, not
 * a summary, and it drives everything downstream: whether to notify, whether to
 * draft, whether to auto-reply while on leave.
 *
 * Getting it wrong in either direction is costly. Call a client's question
 * "no reply needed" and it goes unanswered. Call a newsletter "needs a reply"
 * and the assistant drafts nonsense three times a day and the employee stops
 * trusting the badge — which is worse, because then the real one gets ignored
 * too.
 * ------------------------------------------------------------------------- */

export type TriageVerdict = {
  /** True when a human must answer this for the firm to behave correctly. */
  needsReply: boolean;
  /** Coarse bucket, used for the notification label and for filtering. */
  category: 'client' | 'internal' | 'supplier' | 'notification' | 'marketing' | 'receipt' | 'other';
  /** One sentence saying what it is, for a notification body. */
  summary: string;
  priority: 'Urgent' | 'High' | 'Normal' | 'Low';
  /** Why this verdict — kept so a wrong call can be understood later. */
  reason: string;
  model: string;
};

/**
 * Cheap pre-filter.
 *
 * Runs before the model, and exists to save the request budget rather than to
 * decide anything: obvious bulk mail is skipped so that a 100-a-day allowance is
 * spent on messages that could actually need an answer. Anything this cannot
 * rule out goes to the model, so the pre-filter can only ever create work, never
 * suppress a real message.
 */
export function looksLikeBulk(input: { fromAddress: string | null; subject: string | null; labels: string[] }): boolean {
  const address = (input.fromAddress ?? '').toLowerCase();
  const subject = (input.subject ?? '').toLowerCase();

  // Gmail's own verdict is the best signal available and costs nothing.
  if (input.labels.some((label) => ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'SPAM', 'TRASH'].includes(label))) {
    return true;
  }

  // No-reply senders cannot be answered, so they cannot need a reply.
  if (/^(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|bounce)/.test(address.split('@')[0] ?? '')) {
    return true;
  }
  if (/noreply|no-reply|notifications?@|mailer|bounces?@/.test(address)) return true;

  // Bulk-mail headers surface as these senders often enough to be worth catching
  // without asking the model.
  if (/(newsletter|promo|offers?|deals?|sale|% off|unsubscribe)/.test(subject)) return true;

  return false;
}

/**
 * Asks the model whether this message needs an answer.
 *
 * The prompt leads with the asymmetry: missing a reply that mattered is much
 * worse than flagging one that did not, so when genuinely torn it should say
 * yes. But it is also told, explicitly, what does not need a reply, because
 * without that list every marketing email becomes "Needs reply: maybe".
 */
export async function triageMessage(input: {
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  body: string;
  /** Known client addresses, so the model weights them correctly. */
  knownClients?: string[];
  /**
   * Where the message was found. A real person's email sitting in Spam or Trash
   * is often the most important thing in the mailbox, so the model is told —
   * otherwise it judges the content alone and may dismiss a client's urgent
   * question because the wording happens to look like bulk mail.
   */
  inTrash?: boolean;
  inSpam?: boolean;
}): Promise<TriageVerdict> {
  const { data, model } = await askJson<Omit<TriageVerdict, 'model'>>({
    system: [
      'You triage business email for BenKim Associates, an audit, tax and advisory firm in Nairobi, Kenya.',
      'Decide whether the message requires a reply from the employee.',
      '',
      'These do NOT need a reply, and should be classified by category:',
      '- Automated notifications (security alerts, sign-in alerts, delivery notices, system messages).',
      '- Marketing, advertising, newsletters, promotions, product announcements, offers.',
      '- Receipts and invoices for services the firm already paid for - UNLESS the message disputes a charge or asks for action.',
      '- Social media notices, calendar invitations the employee has not been asked to respond to, and digests.',
      '',
      'These DO need a reply:',
      '- A question addressed to the firm or the employee, from a person.',
      '- A client, supplier or colleague asking for information, a document, a decision, a meeting or a correction.',
      '- Anything with a deadline, a dispute, a complaint, a payment request requiring approval, or an error that needs correcting.',
      '- Anything from a known client, unless it is clearly automated bulk mail.',
      '',
      'When genuinely uncertain whether it needs a reply, choose needsReply true. A missed reply costs the firm',
      'a client; an extra notification costs an employee one glance.',
      '',
      'Answer from the message text only. Never invent a detail.',
      'Return JSON only with keys: needsReply (boolean), category (one of "client","internal","supplier",',
      '"notification","marketing","receipt","other"), summary (string, one sentence, max 25 words),',
      'priority (one of "Urgent","High","Normal","Low"), reason (string, max 20 words, why this verdict).',
    ].join('\n'),
    user: [
      `From: ${input.fromName ?? ''} <${input.fromAddress ?? 'unknown'}>`,
      `Subject: ${input.subject ?? '(no subject)'}`,
      input.inSpam ? 'NOTE: this message is sitting in the Spam folder. Judge it on its content; if it is a genuine message from a person that needs an answer, say so.' : '',
      input.inTrash ? 'NOTE: this message is sitting in the Trash folder. Judge it on its content; if it is a genuine message from a person that needs an answer, say so.' : '',
      input.knownClients?.length ? `Known client addresses at this firm: ${input.knownClients.slice(0, 40).join(', ')}` : '',
      '',
      trim(input.body, 4000),
    ].filter(Boolean).join('\n'),
    maxTokens: 800,
  });

  const category = (['client', 'internal', 'supplier', 'notification', 'marketing', 'receipt', 'other'] as const)
    .includes(data.category) ? data.category : 'other';
  const priority = (['Urgent', 'High', 'Normal', 'Low'] as const).includes(data.priority) ? data.priority : 'Normal';

  return {
    needsReply: data.needsReply === true,
    category,
    summary: String(data.summary ?? '').trim() || 'No summary available.',
    priority,
    reason: String(data.reason ?? '').trim(),
    model,
  };
}
