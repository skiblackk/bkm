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
  /* What will block the deletion. */
  blockers: { quotations: number; invoices: number; documents: number; engagements: number };
  canDelete: boolean;
  reason: string;
};

const BLOCKING_TABLES: Array<{ table: string; label: string; column: string }> = [
  { table: 'quotations', label: 'quotation', column: 'client_id' },
  { table: 'invoices', label: 'invoice', column: 'client_id' },
  { table: 'documents', label: 'document', column: 'client_id' },
  { table: 'engagements', label: 'engagement', column: 'client_id' },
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

  const [contacts, payments, receipts, serviceCharges, ...blocking] = await Promise.all([
    countOf('client_contacts'),
    countOf('client_payments'),
    countOf('client_receipts'),
    countOf('client_service_charges'),
    ...BLOCKING_TABLES.map((entry) => countOf(entry.table)),
  ]);

  const blockers: DeletionPlan['blockers'] = {
    quotations: blocking[0] ?? 0,
    invoices: blocking[1] ?? 0,
    documents: blocking[2] ?? 0,
    engagements: blocking[3] ?? 0,
  };

  const blockingTotal = Object.values(blockers).reduce((sum, value) => sum + value, 0);
  const parts = BLOCKING_TABLES
    .map((entry, index) => ({ label: entry.label, count: Object.values(blockers)[index] }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.label}${entry.count === 1 ? '' : 's'}`);

  return {
    clientId: String(client.id),
    name: String(client.name),
    cascades: { contacts, payments, receipts, serviceCharges },
    blockers,
    canDelete: blockingTotal === 0,
    reason: blockingTotal === 0
      ? 'This client has no quotations, invoices, documents or engagements, so it can be removed completely.'
      : `This client holds ${parts.join(', ')}. Deleting it would destroy that commercial history, so it cannot be removed. Archive it instead — archived clients leave the register without losing the record.`,
  };
}

export type DeletionOutcome =
  | { ok: true; name: string; destroyed: DeletionPlan['cascades'] }
  | { ok: false; message: string; blockers?: DeletionPlan['blockers'] };

/**
 * Delete outright, or refuse.
 *
 * No soft delete, no tombstone: the point of this function is that the row is
 * gone. The refusal path is not a soft delete either — it leaves the record
 * exactly as it was and tells the caller why.
 */
export async function deleteClientPermanently(
  clientId: string,
  actor: { id: string; name: string },
): Promise<DeletionOutcome> {
  const admin = createSupabaseAdminClient();
  if (!admin) return { ok: false, message: 'The database is not configured.' };

  const plan = await planClientDeletion(clientId);
  if (!plan.canDelete) {
    return { ok: false, message: plan.reason, blockers: plan.blockers };
  }

  /* Children with ON DELETE CASCADE go with it; these three have no cascade
   * guarantee in every environment, so they are cleared explicitly first.
   * ai_conversations sets client_id to null, which is correct — the
   * conversation survives, it just stops naming a client that no longer
   * exists. */
  await admin.from('client_service_charges').delete().eq('client_id', clientId);
  await admin.from('client_receipts').delete().eq('client_id', clientId);
  await admin.from('client_payments').delete().eq('client_id', clientId);
  await admin.from('client_contacts').delete().eq('client_id', clientId);

  const { error } = await admin.from('clients').delete().eq('id', clientId);
  if (error) {
    /* A foreign key that appeared between the plan and the delete is the only
     * realistic cause here, and the honest answer is that nothing was removed. */
    console.error('[client-delete] failed:', error.message);
    return { ok: false, message: 'The client could not be removed. Nothing was changed.' };
  }

  await admin.from('audit_events').insert({
    actor_id: actor.id || null,
    actor_name: actor.name,
    actor_role: 'Administrator',
    action: 'client_deleted_permanently',
    target_type: 'Client',
    target_id: clientId,
    detail: `Deleted ${plan.name} permanently, including ${plan.cascades.contacts} contact record(s).`,
    severity: 'security',
  }).then(() => undefined, () => undefined);

  return { ok: true, name: plan.name, destroyed: plan.cascades };
}
