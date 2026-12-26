/**
 * Module C — document classification and review routing.
 *
 * On upload the parser reads the file; this module then classifies it through
 * the configured AI provider (JSON validated with zod) to get a document type,
 * probable client, period, confidence and any issues. Rules in code add the
 * flags the model cannot reliably decide — duplicate (same checksum),
 * unreadable (no text extracted), wrong client and missing period. Anything
 * below the configurable confidence threshold, or carrying an issue, is routed
 * to the review queue. Nothing is overwritten automatically: staff approve,
 * reclassify or flag.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getAiProvider, resolveModel, chatCompletionsUrl } from './ai-provider';
import { createSupabaseAdminClient } from './supabase/admin';

export type DocumentIssue = 'duplicate' | 'unreadable' | 'wrong_client' | 'missing_period' | 'low_confidence' | 'unclassified';
export type ReviewStatus = 'filed' | 'needs_review' | 'broken';

export type ClassificationResult = {
  documentType: string | null;
  classification: string | null;
  clientMatchId: string | null;
  clientMatchName: string | null;
  period: string | null;
  confidence: number | null;
  issues: DocumentIssue[];
  reasoning: string;
  reviewStatus: ReviewStatus;
  source: 'ai' | 'heuristic';
};

/** sha256 of the raw bytes — the duplicate-detection key. */
export function computeChecksum(bytes: Buffer | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const classificationSchema = z.object({
  document_type: z.string().nullable(),
  classification: z.enum(['accounting', 'tax', 'banking', 'payroll', 'audit', 'legal', 'contract', 'correspondence', 'other']).nullable(),
  probable_client: z.string().nullable(),
  period: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  issues: z.array(z.enum(['unreadable', 'missing_period', 'low_confidence'])).default([]),
  reasoning: z.string(),
});

/** Read the configurable confidence threshold from bkm_config (default 0.7). */
export async function getConfidenceThreshold(): Promise<number> {
  const admin = createSupabaseAdminClient();
  if (!admin) return 0.7;
  const { data } = await admin.from('bkm_config').select('value').eq('key', 'document_confidence_threshold').maybeSingle();
  const parsed = Number(data?.value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : 0.7;
}

/**
 * Classify a document. Prefers the AI provider; when no model is configured it
 * falls back to a filename/text heuristic so an upload still gets a review
 * status instead of being left unclassified.
 */
export async function classifyDocument(input: {
  filename: string;
  text: string;
  checksum: string;
  knownClients: Array<{ id: string; name: string }>;
}): Promise<ClassificationResult> {
  const threshold = await getConfidenceThreshold();
  const provider = getAiProvider();
  const trimmed = input.text.slice(0, 12000);

  if (!provider) {
    return heuristicClassification(input, threshold);
  }

  const model = await resolveModel(provider);
  const clientNames = input.knownClients.map((client) => client.name).join(', ') || '(no clients on file)';
  const system = `You classify uploaded business documents for BenKim Associates, an audit and advisory firm in Nairobi, Kenya. Given a document filename and its extracted text, decide what it is and which client it likely belongs to. Respond with ONLY a JSON object, no prose, matching this shape:
{"document_type": string|null, "classification": "accounting"|"tax"|"banking"|"payroll"|"audit"|"legal"|"contract"|"correspondence"|"other"|null, "probable_client": string|null, "period": string|null (a period label like "FY2026" or "Q1 2026" if the document states one, else null), "confidence": number between 0 and 1, "issues": array of "unreadable"|"missing_period"|"low_confidence", "reasoning": string}.
Rules: set confidence low (under 0.5) if the text is empty or garbled. Set "missing_period" if a period-bearing document has no discernible period. Only name a client that appears verbatim in the client list. Never invent figures.`;
  const user = `Clients on file: ${clientNames}\n\nFilename: ${input.filename}\n\nExtracted text:\n${trimmed || '(no text could be extracted)'}`;

  try {
    const response = await fetch(chatCompletionsUrl(provider.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
      body: JSON.stringify({ model, max_completion_tokens: 800, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    if (!response.ok) {
      return heuristicClassification(input, threshold);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const raw = payload.choices?.[0]?.message?.content?.trim() ?? '';
    const jsonText = raw.replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
    const parsed = classificationSchema.parse(JSON.parse(jsonText));
    return finalise(parsed, input, threshold, 'ai');
  } catch {
    return heuristicClassification(input, threshold);
  }
}

function finalise(
  parsed: z.infer<typeof classificationSchema>,
  input: { checksum: string; knownClients: Array<{ id: string; name: string }> },
  threshold: number,
  source: 'ai' | 'heuristic',
): ClassificationResult {
  const issues: DocumentIssue[] = [...parsed.issues];
  if (parsed.confidence < threshold) issues.push('low_confidence');

  // Rule: duplicate detection by checksum (resolved by the caller/DB check).
  const clientMatch = input.knownClients.find((client) => client.name.toLowerCase() === (parsed.probable_client ?? '').toLowerCase()) ?? null;
  if (parsed.probable_client && !clientMatch) issues.push('wrong_client');

  let reviewStatus: ReviewStatus = 'needs_review';
  if (issues.length === 0 && parsed.confidence >= threshold) reviewStatus = 'filed';
  if (parsed.issues.includes('unreadable')) reviewStatus = 'broken';

  return {
    documentType: parsed.document_type,
    classification: parsed.classification,
    clientMatchId: clientMatch?.id ?? null,
    clientMatchName: clientMatch?.name ?? parsed.probable_client ?? null,
    period: parsed.period,
    confidence: parsed.confidence,
    issues,
    reasoning: parsed.reasoning,
    reviewStatus,
    source,
  };
}

/** Fallback when no AI model is configured: name-based guess, low confidence. */
function heuristicClassification(input: { filename: string; text: string; checksum: string; knownClients: Array<{ id: string; name: string }> }, threshold: number): ClassificationResult {
  const lower = input.filename.toLowerCase();
  const text = input.text ?? '';
  const empty = !text.trim();
  let documentType: string | null = null;
  let classification: ClassificationResult['classification'] = null;
  if (/bank|statement/.test(lower)) { documentType = 'Bank statement'; classification = 'banking'; }
  else if (/payroll|payroll|salary/.test(lower)) { documentType = 'Payroll'; classification = 'payroll'; }
  else if (/tax|vat|paye|return/.test(lower)) { documentType = 'Tax return'; classification = 'tax'; }
  else if (/invoice|ledger|trial|balance/.test(lower)) { documentType = 'Accounting'; classification = 'accounting'; }
  else if (/audit/.test(lower)) { documentType = 'Audit'; classification = 'audit'; }
  else if (/contract|agreement/.test(lower)) { documentType = 'Contract'; classification = 'contract'; }

  const confidence = empty ? 0.1 : classification ? 0.4 : 0.2;
  const issues: DocumentIssue[] = [];
  if (empty) issues.push('unreadable');
  if (confidence < threshold) issues.push('low_confidence');

  return {
    documentType,
    classification,
    clientMatchId: null,
    clientMatchName: null,
    period: null,
    confidence,
    issues,
    reasoning: empty
      ? 'No AI model is configured and no text could be extracted from the file, so it was flagged unreadable for review.'
      : `No AI model is configured; classified from the filename only at low confidence and routed to review.`,
    reviewStatus: empty ? 'broken' : 'needs_review',
    source: 'heuristic',
  };
}

/**
 * Apply the duplicate rule against the register: if a document with the same
 * checksum already exists, flag this one as a duplicate.
 */
export async function findDuplicateChecksum(checksum: string, excludeId?: string): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  if (!admin) return false;
  let query = admin.from('document_extractions').select('id').eq('checksum', checksum).limit(1);
  if (excludeId) query = query.neq('id', excludeId);
  const { data } = await query;
  return (data ?? []).length > 0;
}

/**
 * Staff review action: approve, reclassify or flag a document. Approving a
 * document linked to a checklist item ticks that item (handled by the caller
 * through the checklist API). Nothing is overwritten automatically — the
 * reviewer's choice is the only thing that changes the review status.
 */
export async function reviewDocument(input: {
  documentId: string;
  action: 'approve' | 'reclassify' | 'flag';
  documentType?: string | null;
  classification?: string | null;
  clientMatchId?: string | null;
  period?: string | null;
  issue?: DocumentIssue | null;
}, actor: { id: string; name: string; role: string }) {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Document review requires the Supabase service key.');

  const patch: Record<string, unknown> = { reviewed_by: actor.id, reviewed_at: new Date().toISOString() };
  if (input.action === 'approve') {
    patch.review_status = 'filed';
    patch.issues = [];
  } else if (input.action === 'flag') {
    patch.review_status = 'broken';
    if (input.issue) {
      const { data } = await admin.from('document_extractions').select('issues').eq('id', input.documentId).maybeSingle();
      const current = (data?.issues as DocumentIssue[]) ?? [];
      if (!current.includes(input.issue)) patch.issues = [...current, input.issue];
    }
  } else if (input.action === 'reclassify') {
    patch.review_status = 'filed';
    if (input.documentType !== undefined) patch.document_type = input.documentType;
    if (input.classification !== undefined) patch.classification = input.classification;
    if (input.clientMatchId !== undefined) patch.client_match = input.clientMatchId;
    if (input.period !== undefined) patch.period = input.period;
  }

  const { data, error } = await admin.from('document_extractions').update(patch).eq('id', input.documentId).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}
