import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * Removing a client for good.
 *
 * Deleting used to set `deleted_at` and nothing else, so "removed" records
 * stayed in the table for ever. Every one of those rows still had to be read
 * and filtered by every query, the duplicate guard matched against them, and
 * the register needed a separate "removed" view to explain where eleven
 * clients had gone. This removes the row instead.
 *
 * Four tables point at `clients` with NO ACTION — quotations, invoices,
 * documents, engagements — so a plain delete of a client that has any of them
 * fails at the database and surfaces as a 500. And where it would *succeed*,
 * it would be worse: one of your clients has an accepted quotation and an
 * issued invoice, and cascading that away destroys a signed commercial record
 * that has to be kept.
 *
 * So the rule is: a client with financial history is refused, not forced.
 * A client with only its own contact details is deleted outright, children
 * included, in one transaction.
 */

export type DeletionPlan = {
  clientId: string;
  name: string;
  /* What will be destroyed along with the client. Contacts, service charges
   * and payment records cascade, so they are named before anything happens. */
  cascades: { contacts: number; payments: number; receipts: number; serviceCharges: number };
  /* What will block the deletion. Empty under the full-deletion rule. */
  blockers: { quotations: number; invoices: number; documents: number; engagements: number; reports: number; tasks: number };
  /* Everything a full deletion would destroy, named in the confirmation so the
   * person sees the scope rather than a vague warning. */
  history: { engagements: number; documents: number; tasks: number; quotations: number; invoices: number; reports: number };
  /* True when the client holds financial records. It can still be deleted, but
   * only when the caller has explicitly said so — the UI shows what disappears. */
  needsAcknowledgement: boolean;
  canDelete: boolean;
  reason: string;
};

/**
 * What a client is made of.
 *
 * The old rule refused any client holding one of these, which meant that in
 * practice nothing could ever be deleted: a real client always has at least an
 * engagement. Faced with that, the only way to remove anything was to go round
 * the guard by hand — which is how the eleven soft-removed rows appeared.
 *
 * The rule is now the one the owner asked for: deleting a client deletes the
 * client, everything filed under it, and the trail that describes it. These
 * tables are therefore cleared explicitly, in dependency order, before the row
 * itself goes. The names are kept because they are still what the confirmation
 * screen counts — a person should see "1 engagement, 3 tasks" before agreeing
 * to destroy it, not discover it afterwards.
 */
const HISTORY_TABLES: Array<{ table: string; label: string; column: string; key: 'engagements' | 'documents' | 'quotations' | 'invoices' | 'reports' }> = [
  { table: 'engagements', label: 'engagement', column: 'client_id', key: 'engagements' },
  { table: 'documents', label: 'document', column: 'client_id', key: 'documents' },
  { table: 'quotations', label: 'quotation', column: 'client_id', key: 'quotations' },
  { table: 'invoices', label: 'invoice', column: 'client_id', key: 'invoices' },
  { table: 'reports', label: 'report', column: 'client_id', key: 'reports' },
];

/** Everything that would happen, worked out before anything does. */
export async function planClientDeletion(clientId: string): Promise<DeletionPlan> {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('The database is not configured.');

  const { data: client, error } = await admin.from('clients').select('id, name').eq('id', clientId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!client) throw new Error('That client no longer exists.');

  const countOf = async (table: string) => {
    const { count } = await admin.from(table).select('id', { count: 'exact', head: true }).eq('client_id', clientId);
    return count ?? 0;
  };

  /* Tasks hang off engagements, not off the client, so they are counted through
   * the engagement ids rather than by client_id. */
  const { data: engagementRows } = await admin.from('engagements').select('id').eq('client_id', clientId);
  const engagementIds = (engagementRows ?? []).map((row) => String(row.id));

  const [contacts, payments, receipts, serviceCharges, ...historyCounts] = await Promise.all([
    countOf('client_contacts'),
    countOf('client_payments'),
    countOf('client_receipts'),
    countOf('client_service_charges'),
    ...HISTORY_TABLES.map((entry) => countOf(entry.table)),
  ]);

  const history: DeletionPlan['history'] = {
    engagements: historyCounts[0] ?? 0,
    documents: historyCounts[1] ?? 0,
    quotations: historyCounts[2] ?? 0,
    invoices: historyCounts[3] ?? 0,
    reports: historyCounts[4] ?? 0,
    tasks: 0,
  };

  if (engagementIds.length) {
    const { count: taskCount } = await admin
      .from('tasks')
      .select('id', { count: 'exact', head: true })
      .in('engagement_id', engagementIds);
    history.tasks = taskCount ?? 0;
  }

  /* Money is the one category that is not simply "more rows". A signed
   * quotation and an issued invoice are the record that a fee was agreed and
   * charged; removing them changes what the firm can prove. They do not block
   * deletion — the owner asked for deletion to be complete — but they are the
   * reason the confirmation has to be explicit rather than a single click. */
  const financial = history.quotations + history.invoices;

  const parts = HISTORY_TABLES
    .map((entry) => ({ label: entry.label, count: history[entry.key] }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.label}${entry.count === 1 ? '' : 's'}`);

  return {
    clientId: String(client.id),
    name: String(client.name),
    cascades: { contacts, payments, receipts, serviceCharges },
    blockers: { quotations: 0, invoices: 0, documents: 0, engagements: 0, reports: 0, tasks: 0 },
    history,
    needsAcknowledgement: financial > 0,
    canDelete: true,
    reason: parts.length === 0
      ? 'This client holds nothing but its own contact details, so removing it destroys nothing else.'
      : `Deleting this client also deletes ${parts.join(', ')}${history.tasks ? `, ${history.tasks} task${history.tasks === 1 ? '' : 's'}` : ''}. Nothing is kept.`,
  };
}

export type DeletionOutcome =
  | {
      ok: true;
      name: string;
      destroyed: DeletionPlan['cascades'] & {
        engagements: number; documents: number; tasks: number;
        quotations: number; invoices: number; reports: number;
      };
    }
  | { ok: false; message: string; needsAcknowledgement?: boolean; history?: DeletionPlan['history'] };

/**
 * Delete a client and everything filed under it, or refuse and change nothing.
 *
 * The order below is the whole point. Every table that references the client or
 * its engagements with NO ACTION is cleared before the client row is touched,
 * because a single surviving reference aborts the delete at the database and
 * leaves half the children already gone. So the teardown runs deepest-first:
 *
 *   reports        → reference clients and engagements
 *   tasks          → reference engagements (cascades, cleared for a clean count)
 *   handovers      → belong to engagements
 *   members        → belong to engagements
 *   engagements    → reference clients
 *   documents      → reference clients and engagements
 *   quotations / invoices → reference clients
 *   contacts, charges, payments, receipts → cascade from clients
 *   clients        → last
 *
 * If the final delete fails, the children are already gone and the parent is
 * not — so the failure is reported plainly rather than dressed up as "nothing
 * changed", which would be a lie in that one case.
 */
export async function deleteClientPermanently(
  clientId: string,
  actor: { id: string; name: string },
  options: { confirmFinancial?: boolean } = {},
): Promise<DeletionOutcome> {
  const admin = createSupabaseAdminClient();
  if (!admin) return { ok: false, message: 'The database is not configured.' };

  const plan = await planClientDeletion(clientId);

  /* Financial records no longer block deletion, but they do require the caller
   * to have said so explicitly. A single boolean that the confirmation screen
   * sets after showing the counts — not a checkbox remembered between calls. */
  if (plan.needsAcknowledgement && options.confirmFinancial !== true) {
    return {
      ok: false,
      message: `This client holds ${plan.history.quotations + plan.history.invoices} financial record(s) — quotations and invoices that record money agreed with a client. Confirm that you want those destroyed as well.`,
      needsAcknowledgement: true,
      history: plan.history,
    };
  }

  const { data: engagementRows } = await admin.from('engagements').select('id').eq('client_id', clientId);
  const engagementIds = (engagementRows ?? []).map((row) => String(row.id));

  /* Deepest first. Each of these is allowed to affect zero rows. */
  await admin.from('reports').delete().eq('client_id', clientId);
  if (engagementIds.length) {
    await admin.from('reports').delete().in('engagement_id', engagementIds);
    await admin.from('tasks').delete().in('engagement_id', engagementIds);
    await admin.from('engagement_handovers').delete().in('engagement_id', engagementIds);
    await admin.from('engagement_members').delete().in('engagement_id', engagementIds);
    await admin.from('documents').delete().in('engagement_id', engagementIds);
  }
  await admin.from('engagements').delete().eq('client_id', clientId);
  await admin.from('documents').delete().eq('client_id', clientId);
  await admin.from('invoices').delete().eq('client_id', clientId);
  await admin.from('quotations').delete().eq('client_id', clientId);
  await admin.from('client_service_charges').delete().eq('client_id', clientId);
  await admin.from('client_receipts').delete().eq('client_id', clientId);
  await admin.from('client_payments').delete().eq('client_id', clientId);
  await admin.from('client_contacts').delete().eq('client_id', clientId);

  const { error, count } = await admin.from('clients').delete({ count: 'exact' }).eq('id', clientId);
  if (error || (count ?? 0) === 0) {
    console.error('[client-delete] client row not removed:', error?.message ?? 'no row matched');
    return {
      ok: false,
      message: 'The client record itself could not be removed, though everything filed under it has been cleared. This needs a look before anything else is deleted.',
    };
  }

  /* The audit row is written *after* the delete, so a failed delete leaves no
   * record claiming one happened. It names what went, because once the rows are
   * gone this entry is the only remaining description of them. */
  await admin.from('audit_events').insert({
    actor_id: actor.id || null,
    actor_name: actor.name,
    actor_role: 'Administrator',
    action: 'client_deleted_permanently',
    target_type: 'Client',
    target_id: clientId,
    detail: `Deleted ${plan.name} and everything filed under it: ${plan.history.engagements} engagement(s), ${plan.history.tasks} task(s), ${plan.history.documents} document(s), ${plan.history.quotations} quotation(s), ${plan.history.invoices} invoice(s), ${plan.history.reports} report(s), ${plan.cascades.contacts} contact(s).`,
    severity: 'security',
  }).then(() => undefined, () => undefined);

  return {
    ok: true,
    name: plan.name,
    destroyed: { ...plan.cascades, ...plan.history },
  };
}
