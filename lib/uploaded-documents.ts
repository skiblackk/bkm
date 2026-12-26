/**
 * Uploaded client documents.
 *
 * Files are parsed on upload and the extracted text plus the computed
 * accounting analysis are stored in `document_extractions`, so a document can
 * be reopened and questioned days later instead of vanishing when the
 * serverless instance recycles. Raw bytes are not retained.
 */

import { randomUUID } from 'node:crypto';
import { parseDocument, type Grid } from './document-parser';
import { analyseDocument, type DocumentAnalysis } from './accounting-engine';
import { createSupabaseAdminClient } from './supabase/admin';
import { extractPdfWithAdobe } from './adobe-pdf-extract';
import { classifyDocument, computeChecksum, findDuplicateChecksum, type ClassificationResult, type DocumentIssue } from './document-classification';

export type ScanStatus = 'AI analyzed' | 'Extracted for review' | 'Failed';

export type DocumentKeyField = { label: string; value: string };

export type UploadedDocument = {
  id: string;
  ownerId: string;
  clientId: string;
  clientName: string;
  filename: string;
  size: number;
  mimeType: string;
  uploadedAt: string;
  status: ScanStatus;
  summary: string;
  keyFields: DocumentKeyField[];
  transactions: { date: string; description: string; amount: string }[];
  warnings: string[];
  analysis: DocumentAnalysis | null;
  classification: ClassificationResult | null;
  checksum: string;
};

type StoredDocument = UploadedDocument & { extractedText: string; grid: Grid };

/** Kept only so a document uploaded moments ago can be read before the row lands. */
const recent = new Map<string, StoredDocument>();

const money = (currency: string, value: number) => `${currency} ${value.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function summarise(filename: string, analysis: DocumentAnalysis, rowCount: number): { summary: string; keyFields: DocumentKeyField[]; transactions: UploadedDocument['transactions']; status: ScanStatus } {
  const currency = analysis.currency;
  const totals = analysis.statements.totals;
  const keyFields: DocumentKeyField[] = [
    { label: 'Rows read', value: rowCount.toLocaleString() },
    { label: 'Transactions counted', value: analysis.diagnostics.rowsCounted.toLocaleString() },
    { label: 'Currency', value: currency },
  ];
  let summary: string;
  if (analysis.kind === 'trial-balance') {
    summary = `${filename} was read as a trial balance: ${analysis.diagnostics.rowsCounted} account lines totalling ${money(currency, analysis.diagnostics.debitTotal)} debit and ${money(currency, analysis.diagnostics.creditTotal)} credit. The statements below were calculated from those lines.`;
    keyFields.push({ label: 'Total assets', value: money(currency, totals.assets) }, { label: 'Total liabilities', value: money(currency, totals.liabilities) }, { label: 'Net profit', value: money(currency, totals.netProfit) });
  } else if (analysis.kind === 'ledger') {
    summary = `${filename} was read as a transaction listing: ${analysis.diagnostics.rowsCounted} entries over the period. Money in and money out were classified from the row descriptions, not guessed.`;
    if (analysis.diagnostics.openingBalance !== null) keyFields.push({ label: 'Opening balance', value: money(currency, analysis.diagnostics.openingBalance) });
    if (analysis.diagnostics.closingBalance !== null) keyFields.push({ label: 'Closing balance', value: money(currency, analysis.diagnostics.closingBalance) });
    keyFields.push({ label: 'Net movement', value: money(currency, totals.netProfit) });
  } else {
    summary = `${filename} was read, but no dated rows with amounts were found, so no financial statement could be calculated. The full text is still available to the assistant for questions about its contents.`;
  }
  const transactions = analysis.ledger.slice(0, 60).map((row) => ({
    date: row.date || '—',
    description: row.description.slice(0, 160),
    amount: row.debit ? money(currency, row.debit) : row.credit ? money(currency, row.credit) : row.balance !== null ? money(currency, row.balance) : '—',
  }));
  return { summary, keyFields, transactions, status: analysis.kind === 'unknown' ? 'Extracted for review' : 'AI analyzed' };
}

export async function scanUploadedDocument(input: {
  ownerId: string;
  clientId: string;
  clientName: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}) {
  let parsed = await parseDocument(input.filename, input.mimeType, input.bytes);
  const isPdf = input.filename.toLowerCase().endsWith('.pdf') || input.mimeType === 'application/pdf';
  const adobeConfigured = Boolean(process.env.ADOBE_CLIENT_ID?.trim() && process.env.ADOBE_CLIENT_SECRET?.trim());
  if (isPdf && adobeConfigured) {
    try {
      const adobe = await extractPdfWithAdobe(input.bytes);
      parsed = { ...parsed, text: adobe.text, grid: adobe.grid.length ? adobe.grid : parsed.grid, rowCount: adobe.grid.length || parsed.rowCount, warnings: [...parsed.warnings, 'PDF enhanced with Adobe PDF Extract. Confirm extracted figures against the source document.'] };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Adobe extraction failed.';
      parsed = { ...parsed, warnings: [...parsed.warnings, `Adobe extraction was unavailable; local PDF extraction was used instead. ${reason}`] };
      console.warn('Adobe PDF extraction fallback:', reason);
    }
  }
  const analysis = analyseDocument(parsed.grid, [...parsed.warnings]);
  const { summary, keyFields, transactions, status } = summarise(input.filename, analysis, parsed.grid.length);

  // Module C: classify the document, detect duplicates, and route it for review.
  const adminForClassify = createSupabaseAdminClient();
  const knownClients = adminForClassify
    ? (((await adminForClassify.from('clients').select('id, name').limit(500)).data) ?? []).map((row) => ({ id: String(row.id), name: String(row.name) }))
    : [];
  const checksum = computeChecksum(input.bytes);
  const classification = await classifyDocument({
    filename: input.filename,
    text: parsed.text,
    checksum,
    knownClients,
  });
  if (await findDuplicateChecksum(checksum)) {
    if (!classification.issues.includes('duplicate')) classification.issues.push('duplicate' as DocumentIssue);
    if (classification.reviewStatus === 'filed') classification.reviewStatus = 'needs_review';
  }

  const document: StoredDocument = {
    id: randomUUID(),
    ownerId: input.ownerId,
    clientId: input.clientId,
    clientName: input.clientName,
    filename: input.filename,
    size: input.bytes.length,
    mimeType: input.mimeType,
    uploadedAt: new Date().toISOString(),
    status,
    summary,
    keyFields,
    transactions,
    warnings: analysis.warnings,
    analysis,
    classification,
    checksum,
    extractedText: parsed.text.slice(0, 200000),
    grid: parsed.grid.slice(0, 4000),
  };

  recent.set(document.id, document);
  if (recent.size > 40) { const oldest = Array.from(recent.keys())[0]; if (oldest) recent.delete(oldest); }

  const admin = createSupabaseAdminClient();
  if (admin) {
    await admin.from('document_extractions').insert({
      id: document.id,
      filename: document.filename,
      status: document.status,
      summary: document.summary,
      document_type: document.classification?.documentType ?? null,
      classification: document.classification?.classification ?? null,
      client_match: document.classification?.clientMatchId ?? null,
      period: document.classification?.period ?? null,
      confidence: document.classification?.confidence ?? null,
      review_status: document.classification?.reviewStatus ?? 'needs_review',
      issues: document.classification?.issues ?? [],
      checksum: document.checksum,
      source: 'upload',
      extracted_json: {
        ownerId: document.ownerId,
        clientId: document.clientId,
        clientName: document.clientName,
        size: document.size,
        mimeType: document.mimeType,
        uploadedAt: document.uploadedAt,
        keyFields: document.keyFields,
        transactions: document.transactions,
        warnings: document.warnings,
        analysis: document.analysis,
        extractedText: document.extractedText,
        grid: document.grid,
      },
    }).then(async ({ error }: { error: { message: string } | null }) => {
      if (error && !/relation .* does not exist/i.test(error.message)) console.error('document_extractions insert failed:', error.message);
      if (!error && document.clientId && document.clientId !== 'unassigned') {
        // Keep clients.document_count truthful so the record header matches the
        // evidence actually stored against the client.
        const counted = await admin.rpc('bkm_refresh_client_document_count', { p_client_id: document.clientId });
        if (counted.error) console.error('document count refresh failed:', counted.error.message);
      }
    });
  }

  return document;
}

function fromRow(row: { id: string; filename: string; status: string; summary: string; created_at: string; extracted_json: Record<string, unknown>; document_type?: string | null; classification?: string | null; client_match?: string | null; period?: string | null; confidence?: number | null; review_status?: string; issues?: unknown; checksum?: string | null }): StoredDocument {
  const json = row.extracted_json ?? {};
  return {
    id: String(row.id),
    filename: String(row.filename),
    status: row.status as ScanStatus,
    summary: String(row.summary),
    uploadedAt: String(json.uploadedAt ?? row.created_at),
    size: Number(json.size ?? 0),
    mimeType: String(json.mimeType ?? ''),
    clientId: String(json.clientId ?? ''),
    clientName: String(json.clientName ?? ''),
    ownerId: String(json.ownerId ?? ''),
    keyFields: (json.keyFields as DocumentKeyField[]) ?? [],
    transactions: (json.transactions as UploadedDocument['transactions']) ?? [],
    warnings: (json.warnings as string[]) ?? [],
    analysis: (json.analysis as DocumentAnalysis) ?? null,
    classification: {
      documentType: row.document_type ?? null,
      classification: row.classification ?? null,
      clientMatchId: row.client_match ?? null,
      clientMatchName: null,
      period: row.period ?? null,
      confidence: row.confidence ?? null,
      issues: (row.issues as DocumentIssue[]) ?? [],
      reasoning: '',
      reviewStatus: (row.review_status as ClassificationResult['reviewStatus']) ?? 'needs_review',
      source: 'heuristic' as const,
    },
    checksum: row.checksum ?? '',
    extractedText: String(json.extractedText ?? ''),
    grid: (json.grid as Grid) ?? [],
  };
}

export async function listUploadedDocuments(filter: {
  ownerId: string;
  clientId?: string;
  /**
   * Administrators may inspect every upload. Without this, a file belonging to
   * a deactivated account — or one with no owner recorded at all — became
   * invisible and therefore permanently undeletable.
   */
  includeOthers?: boolean;
}): Promise<UploadedDocument[]> {
  const admin = createSupabaseAdminClient();
  const rows: StoredDocument[] = [];
  if (admin) {
    const { data } = await admin.from('document_extractions').select('id, filename, status, summary, created_at, extracted_json, document_type, classification, client_match, period, confidence, review_status, issues, checksum').order('created_at', { ascending: false }).limit(200);
    for (const row of data ?? []) {
      const item = fromRow(row as never);
      if (!filter.includeOthers && item.ownerId && item.ownerId !== filter.ownerId) continue;
      rows.push(item);
    }
  }
  for (const item of Array.from(recent.values())) {
    if (!filter.includeOthers && item.ownerId !== filter.ownerId) continue;
    if (!rows.some((existing) => existing.id === item.id)) rows.unshift(item);
  }
  rows.sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
  return rows
    .filter((item) => !filter.clientId || item.clientId === filter.clientId)
    .map(({ extractedText: _text, grid: _grid, ...item }) => item);
}

/**
 * Remove an uploaded document.
 *
 * There was previously no way to delete a wrongly uploaded file: it stayed on
 * the client record permanently. Deletion runs through bkm_delete_uploaded_document()
 * so ownership is checked server-side, an audit entry is written, and the
 * client's document count is refreshed in the same transaction. Administrators
 * may remove any upload; everyone else only their own.
 */
export async function deleteUploadedDocument(
  id: string,
  actor: { id: string; name: string; role: string; isAdmin: boolean },
): Promise<void> {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Document storage is not configured.');
  recent.delete(id);
  const { error } = await admin.rpc('bkm_delete_uploaded_document', {
    p_actor_id: actor.id,
    p_actor_name: actor.name,
    p_actor_role: actor.role,
    p_document_id: id,
    p_is_admin: actor.isAdmin,
  });
  if (error) {
    // Belt and braces: if a future schema change reintroduces an unparseable
    // reference, say so in words instead of surfacing a Postgres type error.
    const message = /invalid input syntax for type uuid/i.test(error.message)
      ? 'This document stored a client reference that is not a record id, so the delete was rejected. Report this message so the guard can be widened.'
      : error.message;
    throw new Error(message);
  }
}

/** Full record including the extracted text, for answering a question about it. */
export async function getUploadedDocument(id: string, ownerId: string): Promise<StoredDocument | null> {
  const local = recent.get(id);
  if (local && local.ownerId === ownerId) return local;
  const admin = createSupabaseAdminClient();
  if (!admin) return null;
  const { data } = await admin.from('document_extractions').select('id, filename, status, summary, created_at, extracted_json').eq('id', id).maybeSingle();
  if (!data) return null;
  const item = fromRow(data as never);
  return item.ownerId && item.ownerId !== ownerId ? null : item;
}
