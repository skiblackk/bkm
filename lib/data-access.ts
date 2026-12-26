import { hasSupabaseConfiguration } from './runtime-mode';
import * as production from './supabase-repository';
import type { DemoSnapshot, InternalMessage, Quotation, ReportRecord, TaskAttachment, TaskPriority, TaskStatus } from './types';
import type { AccountingSnapshot, DocumentExtraction, JournalEntry } from './extended-types';
import type { AuditEvent } from './access-control';

/**
 * Data access. There is exactly one store: the Supabase repository. The
 * in-memory demonstration store was removed, so a missing configuration is an
 * error rather than a silent switch to fixture data.
 */

function assertRepositoryReady() {
  if (!hasSupabaseConfiguration) {
    throw new Error('Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY.');
  }
}

export async function getSnapshot(): Promise<DemoSnapshot> {
  assertRepositoryReady();
  return production.getSnapshot();
}

export { getMetrics } from './repository-metrics';

export async function getClient(clientId: string) {
  assertRepositoryReady();
  return production.getClient(clientId);
}

export async function addStaffMember(member: DemoSnapshot['staff'][number]) {
  assertRepositoryReady();
  return production.addStaffMember(member);
}

export async function getAttendance() {
  assertRepositoryReady();
  return production.getAttendance();
}

export async function updateAttendance(
  staffId: string,
  action: 'check-in' | 'check-out',
  note?: string,
  actor?: { id: string; name: string; role: string } | null,
) {
  assertRepositoryReady();
  return production.updateAttendance(staffId, action, note, actor);
}

export async function getInternalMessages(): Promise<InternalMessage[]> {
  assertRepositoryReady();
  return production.getInternalMessages();
}

export async function sendInternalMessage(input: { senderId: string; senderName: string; recipientId: string | 'all'; recipientName: string; body: string; kind?: 'direct' | 'broadcast' | 'alert' }) {
  assertRepositoryReady();
  return production.sendInternalMessage(input);
}

export async function removeUser(staffId: string) {
  assertRepositoryReady();
  return production.removeUser(staffId);
}

export async function assignTask(taskId: string, staffId: string) {
  assertRepositoryReady();
  return production.assignTask(taskId, staffId);
}

export async function getAccounting(options?: { periodStart?: string; periodEnd?: string }): Promise<AccountingSnapshot> {
  assertRepositoryReady();
  return production.getAccounting(options);
}

export async function addJournalEntry(entry: JournalEntry, createdBy?: string | null) {
  assertRepositoryReady();
  return production.addJournalEntry(entry, createdBy);
}

export async function updateJournalStatus(reference: string, options: { to: string; from: string[]; actorId: string; actorName: string; isAdmin: boolean; overrideReason?: string }) {
  assertRepositoryReady();
  return production.updateJournalStatus(reference, options);
}

export async function reverseJournalEntry(reference: string) {
  assertRepositoryReady();
  return production.reverseJournalEntry(reference);
}

export async function getDocumentIntelligence(): Promise<DocumentExtraction> {
  assertRepositoryReady();
  return production.getDocumentIntelligence();
}

export async function approveDocument() {
  assertRepositoryReady();
  return production.approveDocument();
}

export async function recordAudit(input: Omit<AuditEvent, 'id' | 'timestamp'>): Promise<AuditEvent> {
  assertRepositoryReady();
  return production.recordAudit(input);
}

export async function getAuditEvents(filters?: { actorId?: string; action?: string }): Promise<AuditEvent[]> {
  assertRepositoryReady();
  return production.getAuditEvents(filters);
}

export type ClientActor = { id: string; name: string; role: string };

export async function createClient(
  input: { name: string; industry: string; location: string; contactName: string; contactEmail: string; contactPhone?: string; services?: string[]; description?: string },
  actor?: ClientActor,
) {
  assertRepositoryReady();
  return production.createClient(input, actor);
}

export async function updateClient(
  clientId: string,
  patch: {
    name?: string; industry?: string; location?: string; description?: string;
    status?: 'Active' | 'On hold' | 'Archived';
    contactName?: string; contactEmail?: string; contactPhone?: string;
  },
  actor?: ClientActor,
) {
  assertRepositoryReady();
  return production.updateClient(clientId, patch, actor);
}

export async function setClientRelationship(clientId: string, relationship: 'serviced' | 'vendor', actor?: ClientActor) {
  assertRepositoryReady();
  return production.setClientRelationship(clientId, relationship, actor);
}

export async function setClientLogo(clientId: string, logoUrl: string | null, actor?: ClientActor) {
  assertRepositoryReady();
  return production.setClientLogo(clientId, logoUrl, actor);
}

export async function addServiceCharge(
  input: { clientId: string; serviceName: string; description?: string; direction: 'payable' | 'receivable'; amount: number; currency?: string; billingFrequency?: string; effectiveFrom?: string },
  actor?: ClientActor,
) {
  assertRepositoryReady();
  return production.addServiceCharge(input, actor);
}

export async function recordClientPayment(
  input: { clientId: string; chargeId?: string | null; amount: number; currency?: string; paidOn?: string; method?: string; reference?: string; notes?: string },
  actor?: ClientActor,
) {
  assertRepositoryReady();
  return production.recordClientPayment(input, actor);
}

export async function issueReceipt(paymentId: string, notes: string, actor?: ClientActor) {
  assertRepositoryReady();
  return production.issueReceipt(paymentId, notes, actor);
}

export async function updateTask(taskId: string, patch: {
  status?: TaskStatus;
  actor?: { id: string; canEditAny: boolean };
  assignedTo?: string;
  completionNotes?: string;
  priority?: TaskPriority;
  dueDate?: string;
  startDate?: string;
  departmentId?: string;
  attachmentLinks?: TaskAttachment[];
  attachments?: Record<string, unknown>[];
}) {
  assertRepositoryReady();
  return production.updateTask(taskId, patch);
}

/** A task can be deleted only by its author, its assignee before work starts, or a
 * holder of delete_team_tasks. The repository enforces it as well as the API. */
export async function deleteTask(taskId: string, actor: { id: string; canDeleteAny: boolean }) {
  assertRepositoryReady();
  return production.deleteTask(taskId, actor);
}

/** Comments inherit the task's visibility; you cannot comment on work you cannot see. */
export async function addTaskComment(taskId: string, body: string, author: { id: string; name: string }) {
  assertRepositoryReady();
  return production.addTaskComment(taskId, body, author);
}

export async function listEngagementHandovers(engagementId: string) {
  assertRepositoryReady();
  return production.listEngagementHandovers(engagementId);
}

export async function addEngagementHandover(input: Parameters<typeof production.addEngagementHandover>[0], actor: Parameters<typeof production.addEngagementHandover>[1]) {
  assertRepositoryReady();
  return production.addEngagementHandover(input, actor);
}

export async function createEngagement(input: Parameters<typeof production.createEngagement>[0], actor: Parameters<typeof production.createEngagement>[1]) {
  assertRepositoryReady();
  return production.createEngagement(input, actor);
}

// Module B — engagement templates, stages, checklist and sign-off.
export * from './engagement-templates';

export async function findDuplicateClients(name: string, contactEmail = '') {
  assertRepositoryReady();
  return production.findDuplicateClients(name, contactEmail);
}

export async function createTask(input: {
  title: string;
  description?: string;
  clientId?: string;
  engagementId?: string;
  assignedTo?: string;
  priority?: TaskPriority;
  dueDate?: string;
  startDate?: string;
  departmentId?: string;
  attachmentLinks?: TaskAttachment[];
  createdBy?: string;
}) {
  assertRepositoryReady();
  return production.createTask(input);
}

export async function createQuotation(input: { clientId: string; service: string; description: string; terms: string; items: { id: string; description: string; quantity: number; unitPrice: number }[] }): Promise<DemoSnapshot> {
  assertRepositoryReady();
  return production.createQuotation(input);
}

export async function createReport(input: { clientId: string; engagementId: string; reportType: string }): Promise<{ snapshot: DemoSnapshot; report: ReportRecord }> {
  assertRepositoryReady();
  return production.createReport(input);
}

export async function searchForAssistant(question: string) {
  assertRepositoryReady();
  return production.searchForAssistant(question);
}

export async function formatAssistantAnswer(question: string, result: Awaited<ReturnType<typeof searchForAssistant>>): Promise<string> {
  assertRepositoryReady();
  return production.formatAssistantAnswer(question, result as Awaited<ReturnType<typeof production.searchForAssistant>>);
}

export async function listWorkspaceUsers() {
  assertRepositoryReady();
  return (await import('./supabase-repository')).listWorkspaceUsers();
}

export async function wipeWorkspaceData() {
  assertRepositoryReady();
  return (await import('./supabase-repository')).wipeWorkspaceData();
}

export async function provisionUser(input: { name: string; email: string; roleTitle: string; password?: string; isAdmin?: boolean; permissions?: string[] }) {
  assertRepositoryReady();
  return (await import('./supabase-repository')).provisionUser(input);
}
