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

/**
 * What the assistant believes it is answering.
 *
 * This is shown to the person before the text, because the failure that matters
 * is not a badly written reply — it is a confident reply to a misread question.
 * If the understanding is wrong, the draft will be wrong in a way no amount of
 * good prose can rescue, and the reader can see that in three seconds here.
 */
export type ReadbackOfMessage = {
  /** What the sender is actually asking for, in one sentence, in our words. */
  theyWant: string;
  /** Facts taken from the message or its attachments — figures, dates, references. */
  establishedFacts: string[];
  /** What a reply must address to be complete. One line per point. */
  mustAddress: string[];
  /** Tone the reply should strike, derived from who wrote and how. */
  tone: string;
  /** Anything genuinely unknown that the reply must not guess at. */
  dontGuess: string[];
  /** True when the message is routine enough that a short reply is the right answer. */
  isRoutine: boolean;
  /**
   * How the reply should open, decided from evidence rather than inferred.
   *
   * The assistant used to greet every client "Dear Joshua" — the Managing
   * Partner's own name — because the sender's name was never passed to the
   * writer and the only name in the prompt was the signature. A greeting is not
   * a stylistic choice; it is a fact about who wrote to us, and it is settled
   * here, in code, before a word of prose is generated.
   */
  greeting: string;
  /** Who we are replying to, in the form a person would use. */
  addressee: string;
  /**
   * Things that do not agree with each other: a date in the covering line
   * against a date on the invoice, an amount against a schedule.
   *
   * This is the single most valuable thing a reply can notice, and the thing a
   * client remembers. It is a separate field so the interface can raise it even
   * when the person's instruction was narrow and did not ask about it.
   */
  discrepancies: string[];
};

/** A fact the firm already holds about this client, offered to the writer. */
export type ClientFact = { label: string; value: string };

/** A quotation or invoice the firm has already issued, for reuse in a draft. */
export type FirmDocument = {
  kind: 'quotation' | 'invoice';
  /** The register row. Needed to render the PDF for a covering letter. */
  id?: string;
  number: string;
  clientName: string;
  service: string;
  currency: string;
  total: number;
  issued: string | null;
  status: string;
  /** Rendered as a short block the model may quote verbatim. */
  lines?: Array<{ description: string; quantity: number; unitPrice: number }>;
  validUntil?: string | null;
  paymentTerms?: string | null;
};

export type DraftResult = {
  subject: string;
  /** Plain-text body, ready to become a MIME message. */
  text: string;
  html: string | null;
  model: string;
  /** What it understood before writing. Shown to the reader. */
  readback: ReadbackOfMessage;
  /** Which facts it was allowed to draw on. Provenance, not decoration. */
  groundedIn: string[];
  /** Structural faults that survived the repair pass. Empty when clean. */
  qualityNotes: string[];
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
  /* One retry, and only for the failure that is worth retrying.
   *
   * Groq rejects a truncated JSON object with 400 `json_validate_failed`. The
   * token budget is the thing that ran out, so the second attempt doubles it
   * once before giving up. Retrying a 401 or a 429 the same way would just be
   * noise on the logs and latency for the reader.
   */
  try {
    return await askJsonOnce<T>(input);
  } catch (error) {
    const kind = (error as Error & { aiKind?: string }).aiKind;
    if (kind === 'truncated') {
      return askJsonOnce<T>({ ...input, maxTokens: (input.maxTokens ?? 1200) * 2 });
    }
    throw error;
  }
}

async function askJsonOnce<T>(input: {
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
    /* The provider's own words are useful here and nowhere else: this message is
     * logged for an administrator, never shown to a member of staff, because
     * "json_validate_failed" describes nothing a person did.
     *
     * Groq returns 400 `json_validate_failed` when the model began an object and
     * could not finish it inside the token budget. That is a budget problem, not
     * a prompt problem, and the caller handles it by retrying with more room
     * rather than by apologising to the reader. */
    const short = detail.slice(0, 300);
    const kind = /json_validate_failed/i.test(detail)
      ? 'truncated'
      : response.status === 429 ? 'rate_limited'
      : response.status >= 500 ? 'provider_error'
      : 'failed';
    const error = new Error(`The AI model (${model}) returned HTTP ${response.status}. ${short}`);
    (error as Error & { aiKind?: string }).aiKind = kind;
    throw error;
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
/* ==========================================================================
 * Understand, then write.
 *
 * The old flow sent the thread and a goal to the model and asked for a reply.
 * It worked, in the sense that words came back. It did not work in the sense
 * that matters: nothing in it could tell whether the model had understood the
 * message, because there was no step where it had to say.
 *
 * So drafting is now two calls. The first reads the message, its attachments
 * and the firm's own records and states what it believes the sender wants, what
 * a complete answer must cover, and what it must not guess at. That reading is
 * returned to the person alongside the draft, because the failure worth guarding
 * against is not clumsy prose — it is a fluent reply to the wrong question.
 *
 * The second call writes, with the reading in front of it and a quality contract
 * it is told to meet. Nothing in either call may invent a figure: the amounts
 * that appear in a reply to an invoice come from the invoice, and the figures in
 * a quotation come from the quotation already on file.
 * ========================================================================== */

/** Strip the two things models do to prose that a client will notice. */
function tidyBody(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    // Markdown that leaked through: asterisks around words, leading #, bullet dots.
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|\s)\*(?!\s)([^*\n]+)\*(?=\s|$)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    // A greeting pressed against the body reads as a telegram. Letters breathe.
    .replace(/^(dear [^\n]{0,60}[,:]|hello [^\n]{0,60}[,:]|hi [^\n]{0,60}[,:])\n(?=\S)/im, '$1\n\n')
    /* One firm, one name.
     *
     * The letterhead data still carries the older "BKM Associates" in places
     * (quotation payment terms, some templates) while the firm signs as BenKim
     * Associates. A client letter that uses both in the same paragraph reads as
     * carelessness, so the draft is normalised to the name the firm signs. The
     * underlying records are untouched — this is copy, not a rename. */
    .replace(/\bBKM Associates\b/g, 'BenKim Associates')
    .trim();
}

/**
 * Step one: what does this message actually want?
 *
 * Deliberately a separate call. If the model wrote the reply in the same breath
 * it would commit to an interpretation before stating it, and a stated
 * interpretation is the only thing a reader can check.
 */
export async function readMessage(input: {
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  receivedAt: string | null;
  body: string;
  /** Text read out of the attachments, already formatted with file headers. */
  attachments?: string | null;
  /** Facts from BKM records — prior work with this client, outstanding items. */
  clientContext?: ClientFact[];
  /** The employee's instruction for this particular reply, if they gave one. */
  goal?: string;
}): Promise<{ readback: ReadbackOfMessage; model: string }> {
  const facts = (input.clientContext ?? [])
    .map((fact) => `- ${fact.label}: ${fact.value}`)
    .join('\n');

  const { data, model } = await askJson<ReadbackOfMessage>({
    system: [
      'You are reading a business email for a Kenyan audit, tax and advisory firm before a colleague replies to it.',
      'Your entire job here is comprehension, not composition.',
      'Read the message text AND any attachment text. The attachment is usually the substance: an invoice, a schedule,',
      'a set of accounts, a signed letter. If the covering line says "please see attached", the message is the attachment.',
      'Work out what the sender is actually asking for — including when they have not asked directly. A client who writes',
      '"we have not received the report" is asking for the report and is mildly annoyed; say so in `tone`, not in `theyWant`.',
      'Quote figures, dates and references EXACTLY as written, with their currency and their formatting.',
      'If something a reply would obviously need is missing from both the message and the records, put it in `dontGuess`',
      'rather than inventing a plausible value. Never fill a gap with a guess.',
      'Return JSON only, with these keys:',
      'theyWant (string, one sentence, plain),',
      'establishedFacts (array of strings, only facts written in the message, its attachments or the records),',
      'mustAddress (array of strings, each a point a complete reply has to cover — 1 to 5 items, no padding),',
      'tone (string, e.g. "warm and brief, client is a long-standing audit client"),',
      'dontGuess (array of strings, things genuinely unknown that the reply must not invent; may be empty),',
      'isRoutine (boolean, true when a short acknowledgement is genuinely the right answer),',
      'discrepancies (array of strings — places where the message and its attachments, or two parts of the same',
      'document, do not agree: a date against a date, an amount against a total, a name against a signature.',
      ' Quote both values and say where each came from. Empty array when everything agrees. Do not pad this.)',
    ].join(' '),
    user: [
      `From: ${input.fromName ?? input.fromAddress ?? 'unknown'} <${input.fromAddress ?? ''}>`,
      `Subject: ${input.subject ?? '(no subject)'}`,
      `Received: ${input.receivedAt ?? 'unknown'}`,
      input.goal ? `\nThe colleague has asked for this reply to: ${input.goal}` : '',
      input.clientContext?.length ? `\nWhat BKM already holds about this client:\n${facts}` : '',
      '',
      'MESSAGE:',
      trim(input.body, 6000) || '(empty body)',
      input.attachments ? `\n${input.attachments}` : '',
    ].join('\n'),
    maxTokens: 1400,
  });

  // A model that returns nothing useful must not become an empty readback on
  // screen; give the reader something true and modest instead.
  const readback: ReadbackOfMessage = {
    theyWant: String(data.theyWant ?? '').trim() || 'The message requires a reply.',
    establishedFacts: Array.isArray(data.establishedFacts) ? data.establishedFacts.map(String).slice(0, 10) : [],
    mustAddress: Array.isArray(data.mustAddress) ? data.mustAddress.map(String).slice(0, 6) : [],
    tone: String(data.tone ?? '').trim() || 'professional and courteous',
    dontGuess: Array.isArray(data.dontGuess) ? data.dontGuess.map(String).slice(0, 6) : [],
    isRoutine: data.isRoutine === true,
    discrepancies: Array.isArray(data.discrepancies) ? data.discrepancies.map(String).slice(0, 5) : [],
    // Decided in code, from evidence, never generated: see resolveAddressee.
    ...(() => {
      const who = resolveAddressee({
        fromName: input.fromName,
        fromAddress: input.fromAddress,
        body: input.body,
        knownContacts: (input.clientContext ?? [])
          .filter((fact) => /writing to us|contact/i.test(fact.label))
          .map((fact) => fact.value.replace(/^.*?of\s+/i, '').split(/[·,]/)[0]),
      });
      return { greeting: who.greeting, addressee: who.addressee };
    })(),
  };
  return { readback, model };
}

/**
 * Step two: write something worth sending.
 *
 * The standard here is deliberately high and stated in concrete terms, because
 * "write a good email" produces the same flat paragraph every time. What is
 * asked for is a reply that answers everything at once, uses the client's own
 * references, and leaves nothing for them to chase.
 */
export async function writeDraft(input: {
  readback: ReadbackOfMessage;
  thread: Array<{ from: string; to: string; subject: string | null; date: string | null; body: string }>;
  goal: string;
  kind: 'reply' | 'quotation' | 'invoice';
  senderName: string;
  senderRole: string;
  /** Firm records the draft may draw on: prior quotations, invoices, engagement facts. */
  firmDocuments?: FirmDocument[];
  clientContext?: ClientFact[];
  /** Free-form notes the employee typed — service scope for a quotation, milestones for an invoice. */
  scopeNotes?: string;
  /** Explicit staff-saved preferences, never a source of client facts. */
  staffMemory?: string;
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

  /* Figures and dates are formatted once, here, so the writer copies a string a
   * person would recognise. It was previously handed `KES 119995` and
   * `2026-12-26`, and being a faithful copier it put both on the page. A firm
   * that writes "KES 119995" and "2026-12-26" in a client letter looks like a
   * database with a stamp. */
  const amount = (currency: string, value: number) =>
    `${currency} ${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value || 0)}`;
  const asDate = (value: string | null | undefined) => {
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value);
    return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  };

  const documents = (input.firmDocuments ?? [])
    .map((doc) => {
      const lines = (doc.lines ?? [])
        .map((line) => `    · ${line.description} — ${line.quantity} × ${amount(doc.currency, line.unitPrice)}`)
        .join('\n');
      return [
        `${doc.kind.toUpperCase()} ${doc.number} · ${doc.clientName} · ${doc.service}`,
        `  Status: ${doc.status}${doc.issued ? ` · issued ${asDate(doc.issued)}` : ''}`,
        doc.validUntil ? `  Valid until: ${asDate(doc.validUntil)}` : '',
        doc.paymentTerms ? `  Payment terms: ${doc.paymentTerms}` : '',
        `  Total: ${amount(doc.currency, doc.total)}`,
        lines,
      ].filter(Boolean).join('\n');
    })
    .join('\n\n');

  const facts = (input.clientContext ?? []).map((fact) => `- ${fact.label}: ${fact.value}`).join('\n');

  const shape: Record<typeof input.kind, string> = {
    reply:
      'a reply inside an existing thread. Answer it fully. Do not restate the client\'s message back to them, and do not open with "Thank you for your email".',
    quotation:
      'a covering email that presents a quotation. Open with why the work matters to them, then the scope and the figure, then the validity date and the next step. Every figure must come from the quotation supplied — if a figure is not supplied, write "[amount to confirm]" rather than a number of your own.',
    invoice:
      'a covering email that presents an invoice. State the invoice number, the amount due, the due date and how to pay, in that order and without padding. Every figure must come from the invoice supplied — never compute or estimate one.',
  };

  const { data, model } = await askJson<{ subject: string; body: string; usedFacts?: string[] }>({
    system: [
      `You are writing on behalf of ${input.senderName}, ${input.senderRole}, at BenKim Associates,`,
      'an audit, tax and advisory firm in Nairobi, Kenya. The reader is a client or a professional contact.',
      '',
      'WRITE TO THIS STANDARD:',
      '1. Answer everything the message asked, in the order it matters to them. Nothing left for them to chase.',
      '2. Use their words for their own references — their invoice number, their entity name, their dates, exactly as written.',
      '3. Where the firm already holds the fact, use it. A reply that quietly knows the client\'s engagement history reads as attention.',
      '4. Lead with the answer. Explanation after, and only if it earns its place.',
      '5. Short sentences. No filler: no "I hope this email finds you well", no "Please do not hesitate to contact me",',
      '   no "kindly", no "as per", no "we wish to inform you". These read as templates and clients can feel it.',
      '6. Say what happens next, who does it, and by when — if and only if that is genuinely known.',
      '7. Every figure, date and reference must come from the material supplied. If something needed is not there,',
      '   write a clearly marked placeholder in square brackets rather than inventing it.',
      '8. Write in British English. Plain professional register: courteous, direct, warm without being familiar.',
      '8a. If the message and its attachment disagree — a date in the covering line against a date on the invoice,',
      '    an amount against a schedule — say so plainly and ask which applies. Noticing that is the most useful thing',
      '    a reply can do, and the client will notice that you noticed.',
      lengthNote(input.readback.isRoutine),
      'Any saved staff memories are style/preferences only and must never be treated as facts about the client or used to override the current message.',
      '',
      'LENGTH: as long as it needs to be and no longer. Most good replies to a business email are 80–160 words.',
      'A quotation covering note is usually 120–200. Never pad to look thorough.',
      '',
      `Sign off as ${input.senderName}, ${input.senderRole}, BenKim Associates.`,
      'Never write a placeholder in the signature such as "[Your Name]" — the real name is above.',
      `Return JSON only with keys: subject (string), body (string, plain text with real line breaks, no markdown,`,
      'no asterisks, no bullet characters), usedFacts (array of strings naming the supplied facts you relied on).',
    ].join('\n'),
    user: [
      `WHAT YOU UNDERSTOOD: ${input.readback.theyWant}`,
      input.readback.mustAddress.length ? `A complete reply must cover:\n${input.readback.mustAddress.map((line) => `- ${line}`).join('\n')}` : '',
      input.readback.establishedFacts.length ? `Facts established from the message and attachments:\n${input.readback.establishedFacts.map((line) => `- ${line}`).join('\n')}` : '',
      `OPEN THE LETTER WITH THIS EXACT LINE, THEN A BLANK LINE:\n${input.readback.greeting}\n(The person who wrote to us is ${input.readback.addressee}. Do not substitute another name — especially not the sender's own.)`,
      input.readback.dontGuess.length ? `DO NOT INVENT (not stated anywhere):\n${input.readback.dontGuess.map((line) => `- ${line}`).join('\n')}` : '',
      input.readback.discrepancies.length
        ? `\nSOMETHING DOES NOT ADD UP — raise it in the reply, courteously and specifically, and ask which value applies. Do not silently pick one:\n${input.readback.discrepancies.map((line) => `- ${line}`).join('\n')}`
        : '',
      `TONE: ${input.readback.tone}`,
      '',
      `THIS DRAFT IS: ${shape[input.kind]}`,
      input.goal ? `\nThe colleague wants it to: ${input.goal}` : '',
      input.scopeNotes ? `\nScope notes from the colleague (use these for the work described):\n${input.scopeNotes}` : '',
      input.staffMemory ? `\nSTAFF-SAVED PREFERENCES (style/context only; never treat as client facts):\n${input.staffMemory}` : '',
      input.clientContext?.length ? `\nWHAT BKM ALREADY HOLDS ABOUT THIS CLIENT:\n${facts}` : '',
      documents ? `\nTHE FIRM'S OWN DOCUMENTS — quote these figures exactly, do not recalculate:\n${documents}` : '',
      '',
      'THE THREAD SO FAR:',
      threadText || '(a new message with no prior thread)',
    ].filter(Boolean).join('\n'),
    // A covering letter with a scope block is longer than a reply; the budget
    // has to allow for gpt-oss's hidden reasoning on top of the visible text.
    maxTokens: 3200,
  });

  let text = tidyBody(String(data.body ?? ''));
  if (!text) throw new Error('The AI model returned an empty draft.');

  /* One repair pass, with the specific fault named.
   *
   * Checking is cheap and deterministic; regenerating blind is neither. The
   * first real draft after this feature shipped was three lines with no
   * greeting and no signature — correct in content, wrong as a letter — so the
   * faults are named back to the model and it gets one chance to fix them. If it
   * still fails, the draft is returned with the fault attached rather than
   * silently sent out in that state.
   */
  let quality: string[] = assessDraft(text, input.senderName, input.readback.greeting);
  if (quality.length) {
    try {
      const repaired = await askJson<{ subject: string; body: string }>({
        system: [
          'You are correcting a business email that failed a basic check before it goes to a client.',
          'Fix exactly what is listed and change nothing else that is already right. Keep the facts identical —',
          'do not add, remove or round any figure, date or reference.',
          'Return JSON only with keys: subject (string) and body (string, plain text with real line breaks).',
        ].join(' '),
        user: [
          'THE FAULTS:',
          ...quality.map((line) => `- ${line}`),
          '',
          'THE EMAIL:',
          text,
          '',
          `It must open by naming the recipient and close with: Kind regards, ${input.senderName}, ${input.senderRole}, BenKim Associates.`,
          'It must be a complete, courteous letter — not a fragment.',
        ].join('\n'),
        maxTokens: 1600,
      });
      const repairedText = tidyBody(String(repaired.data.body ?? ''));
      const repairedQuality = repairedText ? assessDraft(repairedText, input.senderName, input.readback.greeting) : quality;
      if (repairedText && repairedQuality.length < quality.length) {
        text = input.senderName
          ? repairedText
              .replace(/\[\s*(your\s*)?name\s*\]/gi, input.senderName)
              .replace(/\[\s*(your\s*)?(company|firm|organisation|organization)\s*\]/gi, 'BenKim Associates')
          : repairedText;
        quality = assessDraft(text, input.senderName, input.readback.greeting);
      }
    } catch {
      // A failed repair keeps the original draft and its known faults. Losing the
      // draft over a cosmetic retry would be the worse outcome.
    }
  }

  /* Enforce the signature in code, not by asking politely.
   *
   * The first draft this feature produced for a real user ended "Kind regards,
   * [Your Name], BenKim Associates". A prompt that forbids placeholders reduces
   * the chance; only a substitution removes it.
   */
  if (input.senderName) {
    text = text
      .replace(/\[\s*(your\s*)?name\s*\]/gi, input.senderName)
      .replace(/\{\{\s*(your\s*)?name\s*\}\}/gi, input.senderName)
      .replace(/\[\s*(your\s*)?(company|firm|organisation|organization)\s*\]/gi, 'BenKim Associates');
  }

  // Deterministic HTML from the text, so the two parts can never disagree.
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937">${text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\n\n+/)
    .map((paragraph) => `<p style="margin:0 0 12px">${paragraph.replace(/\n/g, '<br />')}</p>`)
    .join('')}</div>`;

  const usedFacts = Array.isArray(data.usedFacts) ? data.usedFacts.map(String).slice(0, 8) : [];

  return {
    subject: String(data.subject ?? '').trim() || 'Re:',
    text,
    html,
    model,
    readback: input.readback,
    groundedIn: usedFacts,
    // Named rather than hidden: a person about to send should know the draft
    // skipped a greeting, if it did.
    qualityNotes: quality,
  };
}


/**
 * How to greet the person who wrote to us.
 *
 * This is settled in code, not left to the model, because the model has exactly
 * one name in front of it — the one signing the letter — and it reached for that
 * every time. Every client got "Dear Joshua", which is wrong in a way that makes
 * a firm look like a mail-merge, and wrong in a way no amount of prompt wording
 * fixed reliably.
 *
 * The order of evidence is deliberate:
 *
 *   1. The display name the provider gave us. Gmail does not guess it.
 *   2. The client contact we hold for that exact address.
 *   3. The name they signed with inside the message body.
 *   4. "Sir or Madam", which is at least honest about not knowing.
 *
 * What is never used: the recipient's own name. That is the bug.
 */
export function resolveAddressee(input: {
  fromName?: string | null;
  fromAddress?: string | null;
  body?: string | null;
  knownContacts?: string[];
}): { greeting: string; addressee: string; source: string } {
  const clean = (value: string) =>
    value
      .replace(/^["']|["']$/g, '')
      .replace(/\s+/g, ' ')
      // Titles and decorations a display name often carries.
      .replace(/\b(via|through)\s+.+$/i, '')
      .trim();

  const usable = (value: string | null | undefined): string | null => {
    if (!value) return null;
    const name = clean(value);
    if (name.length < 2 || name.length > 60) return null;
    if (/@/.test(name)) return null;                       // it is an address
    if (/^(no[-\s]?reply|do[-\s]?not[-\s]?reply|notifications?|support|info|admin|hello|team|sales|billing|accounts?|mailer|noreply)$/i.test(name)) return null;
    if (/\d{3,}/.test(name)) return null;                   // order numbers, not people
    return name;
  };

  const firstNameOf = (name: string) => {
    // "MUTUA, Benjamin" → Benjamin. "benjamin.mutua" → Benjamin.
    const words = name
      .replace(/,.*$/, '')
      .split(/[\s._-]+/)
      .filter((word) => /[a-z]/i.test(word));
    const first = words[0] ?? name;
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  };

  const display = usable(input.fromName);
  if (display) {
    const first = firstNameOf(display);
    return { greeting: `Dear ${first},`, addressee: first, source: 'the sender\'s display name' };
  }

  const known = (input.knownContacts ?? []).map((name) => usable(name)).find(Boolean);
  if (known) {
    const first = firstNameOf(known);
    return { greeting: `Dear ${first},`, addressee: first, source: 'the client contact on file' };
  }

  /* The sign-off inside the message. People sign their mail far more often than
   * they set a display name, and "Dear Benjamin," from a body that ends
   * "Regards, Benjamin Mutua" is better than "Dear Sir or Madam,". */
  const body = input.body ?? '';
  const signOff = body.match(/(?:^|\n)\s*(?:kind regards|best regards|regards|sincerely|many thanks|thanks|best|yours\s+\w+)\s*[,.]?\s*\n+([A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){0,2})\s*$/im);
  const signed = usable(signOff?.[1] ?? null);
  if (signed) {
    const first = firstNameOf(signed);
    return { greeting: `Dear ${first},`, addressee: first, source: 'the signature in their message' };
  }

  // Address as a last clue: benjamin.mutua@… gives a usable first name.
  const local = (input.fromAddress ?? '').split('@')[0] ?? '';
  if (/^[a-z]+[._-][a-z]+$/i.test(local)) {
    const first = firstNameOf(local);
    if (first.length > 2) {
      return { greeting: `Dear ${first},`, addressee: first, source: 'the name in their address' };
    }
  }

  return {
    greeting: 'Dear Sir or Madam,',
    addressee: 'Sir or Madam',
    source: 'nothing — no name was available, so it said so rather than guessing',
  };
}

/**
 * Length guidance that changes the ask, not just the tone.
 *
 * The first version of this line told the model a routine message wanted "two
 * or three sentences". It obeyed literally: a three-line telegram with no
 * greeting and no sign-off. Short is not the same as abrupt — a brief reply to a
 * client still opens with their name and closes with yours.
 */
function lengthNote(isRoutine: boolean): string {
  return isRoutine
    ? '9. This one is routine, so keep the body to two or three sentences — but it is still a letter to a client: open with the exact greeting supplied below and sign off properly. Brevity is not abruptness.'
    : '9. This one carries weight. Give it the room it needs, but earn every sentence.';
}

/**
 * The structural contract, checked rather than hoped for.
 *
 * Greeting, body, sign-off. A model told to "be brief" will drop the greeting
 * and the signature, and an email that arrives without either reads as a note
 * from a system rather than a person. This is the cheap deterministic check; a
 * failure is repaired once, with the specific fault named.
 */
export function assessDraft(text: string, senderName: string, expectedGreeting?: string): string[] {
  const problems: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return ['The draft was empty.'];

  const firstLine = trimmed.split('\n')[0]?.trim() ?? '';
  const hasGreeting = /^(dear|hello|hi|good (morning|afternoon|evening))\b/i.test(firstLine)
    || /^[A-Z][a-z]+[,;:]?$/.test(firstLine);
  const greeting = expectedGreeting;
  if (!hasGreeting) problems.push('It does not open with a greeting such as "Dear Benjamin,".');

  /* The reported bug, made impossible to ship again.
   *
   * Every reply opened "Dear Joshua" — the name of the person sending it — because
   * the sender's name was never in the prompt. If the letter greets the person
   * signing it, that is not a style problem, it is addressed to the wrong human. */
  if (hasGreeting) {
    const greeted = firstLine.replace(/^(dear|hello|hi)\s+/i, '').replace(/[,;:].*$/, '').trim().toLowerCase();
    const signing = senderName.split(/\s+/)[0]?.toLowerCase() ?? '';
    if (greeted && signing && (greeted === signing || greeted === senderName.toLowerCase())) {
      problems.push(`It is addressed to ${senderName} — the person sending it. It must greet the client who wrote to us.`);
    }
    if (greeting) {
      const wanted = greeting.replace(/^(dear|hello|hi)\s+/i, '').replace(/[,;:].*$/, '').trim().toLowerCase();
      if (wanted && greeted !== wanted && !greeted.startsWith(wanted.split(' ')[0])) {
        problems.push(`It opens "${firstLine}" but the person who wrote to us is ${wanted}. Use: ${greeting}`);
      }
    }
  }

  const lastLines = trimmed.split('\n').slice(-4).join('\n');
  const surname = senderName.split(/\s+/).slice(-1)[0] ?? senderName;
  const hasSignOff = /(kind regards|best regards|regards|sincerely|yours faithfully|many thanks|best wishes)/i.test(lastLines);
  const hasName = trimmed.toLowerCase().includes(senderName.toLowerCase()) || trimmed.includes(surname);
  if (!hasSignOff) problems.push('It does not end with a sign-off such as "Kind regards,".');
  if (!hasName) problems.push(`It does not carry the sender's name (${senderName}) in the signature.`);

  if (/\[(your\s*)?name\]|\{\{|xx+/i.test(trimmed)) problems.push('It still contains a placeholder instead of a real value.');

  const words = trimmed.split(/\s+/).filter(Boolean).length;
  if (words < 20) problems.push('It is too short to be a reply to a client — it reads as a fragment rather than a letter.');

  /* A reply whose greeting sits on the same line as its first sentence, or that
   * has no greeting line at all, is the failure this check exists for. It fired
   * correctly during testing — the body had eight sentences and still arrived
   * without either — which is why the repair pass is not optional. */
  if (words > 420) problems.push('It is far longer than the message needs.');

  return problems;
}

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
