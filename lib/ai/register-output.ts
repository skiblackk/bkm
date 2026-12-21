import { RegisterAgentSchema, type RegisterRecordOutput } from './schemas';

type HealthReport = {
  totals?: { clients?: number };
  noContact?: Array<{ id: string; name: string }>;
  noCharge?: Array<{ id: string; name: string }>;
  payableWithoutService?: Array<{ id: string; name: string }>;
  duplicates?: Array<[string, string]>;
  unassignedDocuments?: number;
  orphanedDocuments?: Array<{ id: string; filename: string }>;
};

/** Convert deterministic register checks to the validated register-record shape. */
export function structuredRegisterFindings(input: unknown): RegisterRecordOutput[] {
  if (!input || typeof input !== 'object') return [];
  const data = input as HealthReport;
  const rows: RegisterRecordOutput[] = [];
  for (const client of data.noContact ?? []) rows.push({ sourceId: client.id, client: client.name, documentType: 'Client record', classification: 'Missing primary contact', confidence: 1, status: 'broken', issues: ['No primary contact with an email is recorded.'], suggestedAction: 'Open the client record and add or verify a primary contact and email.', reasoning: `Register check: no primary contact email linked to client ${client.id}.` });
  for (const client of data.noCharge ?? []) rows.push({ sourceId: client.id, client: client.name, documentType: 'Client service record', classification: 'Missing service charge', confidence: 1, status: 'needs_review', issues: ['No service charge is recorded.'], suggestedAction: 'Confirm the service relationship and add the approved charge, or document why no charge applies.', reasoning: `Register check: no service charge linked to client ${client.id}.` });
  for (const client of data.payableWithoutService ?? []) rows.push({ sourceId: client.id, client: client.name, documentType: 'Supplier record', classification: 'Payable without service description', confidence: 1, status: 'broken', issues: ['The record is classified as paid by BKM but has no service charge or service description.'], suggestedAction: 'Confirm the supplier service and record the approved service/charge details.', reasoning: `Register check: vendor ${client.id} has no linked service charge.` });
  for (const [left, right] of data.duplicates ?? []) rows.push({ client: `${left} / ${right}`, documentType: 'Client records', classification: 'Possible duplicate', confidence: 0.75, status: 'needs_review', issues: ['The names are similar; this check does not establish that the records are duplicates.'], suggestedAction: 'Compare registration details and contact information, then merge or retain both with staff approval.', reasoning: 'Deterministic name-similarity check; human verification is required.' });
  for (const doc of data.orphanedDocuments ?? []) rows.push({ client: 'Client link missing', documentType: doc.filename || 'Uploaded document', classification: 'Orphaned document link', confidence: 1, status: 'broken', issues: ['The document points to a client identifier that no longer exists.'], suggestedAction: 'Open the document record and link it to the correct existing client after verification.', reasoning: `Document extraction ${doc.id} references a client id absent from the active client register.` });
  if (data.unassignedDocuments) rows.push({ client: 'Unassigned', documentType: 'Uploaded documents', classification: 'Documents not linked to clients', confidence: 1, status: 'needs_review', issues: [`${data.unassignedDocuments} uploaded document(s) are not linked to a client.`], suggestedAction: 'Review the unassigned uploads and link each document to the verified client.', reasoning: 'The upload register reports documents without a client identifier.' });
  return RegisterAgentSchema.parse({ records: rows }).records;
}

export function registerHealthSummary(input: unknown, records: RegisterRecordOutput[]) {
  const data = (input && typeof input === 'object' ? input : {}) as HealthReport;
  const affected = new Set<string>();
  for (const row of [...(data.noContact ?? []), ...(data.noCharge ?? []), ...(data.payableWithoutService ?? [])]) affected.add(row.name.toLowerCase());
  for (const pair of data.duplicates ?? []) { affected.add(pair[0].toLowerCase()); affected.add(pair[1].toLowerCase()); }
  const totalClients = Math.max(0, data.totals?.clients ?? 0);
  return {
    totalClients,
    filed: Math.max(0, totalClients - affected.size),
    needsReview: records.filter((record) => record.status === 'needs_review').length,
    broken: records.filter((record) => record.status === 'broken').length,
  };
}
