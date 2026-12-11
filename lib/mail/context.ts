import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import type { ClientFact, FirmDocument } from './assistant';

/**
 * What BKM already knows about the person writing to us.
 *
 * A reply that knows the client's name is fine. A reply that knows we audited
 * their 2025 accounts, that we quoted them for tax advisory in November, and
 * that the quotation is still open — that is the reply a client forwards to a
 * colleague saying "they actually read it".
 *
 * Every fact here comes from a row we hold. Nothing is inferred, and an empty
 * result is a valid answer: a stranger's first email gets a reply to a stranger,
 * not a fabricated history.
 */

const DAY = 86_400_000;

function daysBetween(iso: string | null): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.round((Date.now() - then) / DAY));
}

function money(currency: string, value: number): string {
  return `${currency} ${new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 }).format(value || 0)}`;
}

/** An email address normalised for matching: lower case, no display name. */
export function normaliseAddress(value: string | null | undefined): string {
  const raw = String(value ?? '').trim().toLowerCase();
  const match = raw.match(/<([^>]+)>/);
  return (match ? match[1] : raw).trim();
}

export type MailContext = {
  /** One-line facts for the prompt: history, open items, key dates. */
  facts: ClientFact[];
  /** Prior quotations and invoices that a draft may quote verbatim. */
  documents: FirmDocument[];
  /** The client row this message was matched to, if any. */
  client: { id: string; name: string } | null;
};

/**
 * Build the context for a message from a given address.
 *
 * Matching is deliberately conservative: exact address against the client's
 * contacts or the client's own email, and — failing that — nothing. A wrong
 * client's history attached to a reply is far worse than no history at all.
 */
export async function mailContextFor(input: {
  fromAddress: string | null;
  /** Restrict to documents this person is allowed to see. */
  canSeeFinance: boolean;
}): Promise<MailContext> {
  const admin = createSupabaseAdminClient();
  if (!admin) return { facts: [], documents: [], client: null };

  const address = normaliseAddress(input.fromAddress);
  if (!address || !address.includes('@')) return { facts: [], documents: [], client: null };

  // Find the client: either through a contact row, or the company's own address.
  let clientId: string | null = null;
  let contactName: string | null = null;

  const { data: contact } = await admin
    .from('client_contacts')
    .select('full_name, client_id, is_primary')
    .ilike('email', address)
    .limit(1)
    .maybeSingle();
  if (contact?.client_id) {
    clientId = String(contact.client_id);
    contactName = contact.full_name ? String(contact.full_name) : null;
  } else {
    const { data: clientRow } = await admin
      .from('clients')
      .select('id, name')
      .ilike('email', address)
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    if (clientRow?.id) clientId = String(clientRow.id);
  }
  if (!clientId) return { facts: [], documents: [], client: null };

  const [{ data: client }, { data: engagements }, { data: tasks }, { data: quotations }, { data: invoices }] = await Promise.all([
    admin.from('clients').select('id, name, industry, location, created_at').eq('id', clientId).maybeSingle(),
    admin.from('engagements').select('name, type, status, deadline, progress').eq('client_id', clientId).is('deleted_at', null).limit(6),
    admin.from('tasks').select('title, status, due_date').eq('client_id', clientId).neq('status', 'Completed').limit(6),
    input.canSeeFinance
      ? admin.from('quotations').select('id, quotation_number, status, service_type, currency, total, issue_date, valid_until, payment_terms').eq('client_id', clientId).is('deleted_at', null).order('created_at', { ascending: false }).limit(4)
      : Promise.resolve({ data: null }),
    // Invoices the firm has issued. Same rule as quotations: only for people
    // allowed to see finance, and only ever quoted, never recalculated.
    input.canSeeFinance
      ? admin.from('invoices').select('invoice_number, status, total, issue_date, due_date, currency, quotation_id').eq('client_id', clientId).order('created_at', { ascending: false }).limit(4)
      : Promise.resolve({ data: null }),
  ]);

  const facts: ClientFact[] = [];
  const documents: FirmDocument[] = [];
  const clientName = client?.name ? String(client.name) : 'the client';

  if (contactName) facts.push({ label: 'Writing to us', value: `${contactName} of ${clientName}` });
  else facts.push({ label: 'Writing to us', value: clientName });

  if (client?.industry) facts.push({ label: 'Sector', value: String(client.industry) });
  if (client?.location) facts.push({ label: 'Based in', value: String(client.location) });

  const clientSince = daysBetween(client?.created_at ? String(client.created_at) : null);
  if (clientSince !== null && clientSince > 60) {
    const years = Math.max(1, Math.round(clientSince / 365));
    facts.push({ label: 'Client for', value: years === 1 ? 'about a year' : `about ${years} years` });
  }

  for (const engagement of (engagements ?? []) as Array<Record<string, unknown>>) {
    const status = String(engagement.status ?? '');
    if (/complete|closed/i.test(status)) continue;
    facts.push({
      label: `Open engagement — ${String(engagement.name ?? engagement.type ?? 'work')}`,
      value: `${status || 'in progress'}${engagement.progress ? `, ${engagement.progress}% complete` : ''}${engagement.deadline ? `, deadline ${String(engagement.deadline)}` : ''}`,
    });
  }

  const openTasks = ((tasks ?? []) as Array<Record<string, unknown>>).filter((task) => task.title);
  if (openTasks.length) {
    facts.push({
      label: 'Outstanding with BKM',
      value: openTasks.slice(0, 3).map((task) => String(task.title)).join('; '),
    });
  }

  for (const quotation of (quotations ?? []) as Array<Record<string, unknown>>) {
    documents.push({
      kind: 'quotation',
      id: quotation.id ? String(quotation.id) : undefined,
      number: String(quotation.quotation_number ?? ''),
      clientName,
      service: String(quotation.service_type ?? ''),
      currency: String(quotation.currency ?? 'KES'),
      total: Number(quotation.total ?? 0),
      issued: quotation.issue_date ? String(quotation.issue_date) : null,
      status: String(quotation.status ?? ''),
      validUntil: quotation.valid_until ? String(quotation.valid_until) : null,
      paymentTerms: quotation.payment_terms ? String(quotation.payment_terms) : null,
    });
    // The fact line is what the writer reads first; the document block below it
    // carries the figures it is allowed to quote.
    facts.push({
      label: `Quotation ${quotation.quotation_number}`,
      value: `${String(quotation.service_type ?? '')} · ${money(String(quotation.currency ?? 'KES'), Number(quotation.total ?? 0))} · ${String(quotation.status ?? '')}`,
    });
  }

  for (const invoice of (invoices ?? []) as Array<Record<string, unknown>>) {
    const overdue = invoice.due_date ? new Date(String(invoice.due_date)).getTime() < Date.now() && !/paid/i.test(String(invoice.status ?? '')) : false;
    documents.push({
      kind: 'invoice',
      id: invoice.id ? String(invoice.id) : undefined,
      number: String(invoice.invoice_number ?? ''),
      clientName,
      service: 'Invoice',
      currency: String(invoice.currency ?? 'KES'),
      total: Number(invoice.total ?? 0),
      issued: invoice.issue_date ? String(invoice.issue_date) : null,
      status: overdue ? `${String(invoice.status ?? '')} (overdue)` : String(invoice.status ?? ''),
      validUntil: invoice.due_date ? String(invoice.due_date) : null,
      paymentTerms: invoice.due_date ? `Due ${String(invoice.due_date)}` : null,
    });
    facts.push({
      label: `Invoice ${invoice.invoice_number}`,
      value: `${money(String(invoice.currency ?? 'KES'), Number(invoice.total ?? 0))} · ${overdue ? 'OVERDUE' : String(invoice.status ?? '')}${invoice.due_date ? ` · due ${String(invoice.due_date)}` : ''}`,
    });
  }

  const open = documents.filter((doc) => /^(Draft|Sent|Viewed|Submitted)$/i.test(doc.status));
  if (open.length) {
    facts.push({
      label: 'Waiting on them',
      value: `Quotation ${open[0].number} (${open[0].service}) is ${open[0].status.toLowerCase()} — a nudge is reasonable if the thread is about it`,
    });
  }

  return { facts: facts.slice(0, 10), documents, client: clientId ? { id: clientId, name: clientName } : null };
}


/**
 * The firm's recent quotations and invoices, whoever they belong to.
 *
 * When drafting a covering letter the question is not "what do we hold about
 * the person who just emailed us" — it is "which of our documents are we
 * presenting". Limiting the list to the sender's own file made the picker empty
 * for a client whose contact address we do not have on record, which is most of
 * them on first contact.
 */
export async function recentFirmDocuments(input: {
  kind: 'quotation' | 'invoice';
  limit?: number;
}): Promise<FirmDocument[]> {
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const limit = Math.min(input.limit ?? 12, 25);

  if (input.kind === 'invoice') {
    const { data, error } = await admin
      .from('invoices')
      .select('invoice_number, status, total, issue_date, due_date, currency, clients(name), quotation_id')
      .order('created_at', { ascending: false })
      .limit(limit);
    // A wrong column name used to look exactly like an empty register: the
    // reader was told "no invoice on file" while four quotations sat in the
    // table. Silent emptiness is the most expensive kind of bug here.
    if (error) throw new Error(`invoices could not be read: ${error.message}`);
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
      const client = row.clients as { name?: string } | null;
      return {
        kind: 'invoice' as const,
        id: row.id ? String(row.id) : undefined,
        number: String(row.invoice_number ?? ''),
        clientName: client?.name ?? '',
        service: 'Invoice',
        currency: String(row.currency ?? 'KES'),
        total: Number(row.total ?? 0),
        issued: row.issue_date ? String(row.issue_date) : null,
        status: String(row.status ?? ''),
        validUntil: row.due_date ? String(row.due_date) : null,
        paymentTerms: row.due_date ? `Due ${String(row.due_date)}` : null,
      };
    });
  }

  const { data, error } = await admin
    .from('quotations')
    .select('quotation_number, status, service_type, currency, total, issue_date, valid_until, payment_terms, clients(name)')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`quotations could not be read: ${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const client = row.clients as { name?: string } | null;
    return {
      kind: 'quotation' as const,
      number: String(row.quotation_number ?? ''),
      clientName: client?.name ?? '',
      service: String(row.service_type ?? ''),
      currency: String(row.currency ?? 'KES'),
      total: Number(row.total ?? 0),
      issued: row.issue_date ? String(row.issue_date) : null,
      status: String(row.status ?? ''),
      validUntil: row.valid_until ? String(row.valid_until) : null,
      paymentTerms: row.payment_terms ? String(row.payment_terms) : null,
    };
  });
}
