import crypto from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * The system bridge.
 *
 * A partner system (AgentPlus) connects here to do two things: say what is going
 * wrong, and hold a copy of this system in case the company it runs on is lost.
 *
 * Three decisions shape this file.
 *
 * 1. A CLIENT NEVER SEES IT.
 *
 *    Not "clients do not have a button for it" — that is a UI fact and UI facts
 *    change. Every route behind this feature calls `requireBridgeAccess()` below,
 *    and the tables are RLS-on with no policy at all, so the service role is the
 *    only thing that can read them. Nor is it every administrator: the bridge is
 *    behind its own grant (`manage_system_bridge`), because holding a key to a
 *    whole-database backup is not part of running the workspace. The bridge key is not a session: it belongs to
 *    the partner system, it is scoped to two verbs, and it can be revoked in one
 *    click without touching anybody's login.
 *
 * 2. THE KEY IS SHOWN ONCE.
 *
 *    Only a SHA-256 hash is stored. If it is lost, it is replaced — which is the
 *    only honest way to hold a credential that can read a whole backup.
 *
 * 3. A BACKUP IS DATA, NOT A PICTURE OF IT.
 *
 *    The bundle is the rows, the schema, and — crucially — a list of what it could
 *    not capture. A backup that quietly omits storage objects and then says "backup
 *    complete" is worse than no backup, because someone will one day rely on it.
 */

/**
 * Who may see the bridge.
 *
 * Not "an administrator". An administrator in this firm can run the workspace —
 * people, clients, finance, the audit trail. The bridge is a different kind of
 * thing: it mints a key that can pull a full copy of the database off-site and
 * it shows the operational error feed. That was previously open to any session
 * with `isAdmin`, which in practice meant two accounts, one of them a QA test
 * identity left over from testing.
 *
 * So it is a permission of its own, `manage_system_bridge`, deliberately in the
 * bypass-exclusion set: an administrator does *not* hold it by default. It has
 * to be granted to a named person, it is visible in the permission screen, and
 * it can be taken away again without disabling anybody's account.
 *
 * Every bridge route calls this and nothing else. One guard, one place to audit.
 */
export async function requireBridgeAccess(): Promise<
  | { ok: true; session: { name: string; staffId: string | null } }
  | { ok: false; status: number; error: string }
> {
  const { getDemoSession, hasPermission } = await import('@/lib/auth');
  const session = await getDemoSession();
  // A client account is a client account whatever permissions its role carries:
  // the bridge is never part of what a client is allowed to know about.
  if (!session || session.account?.startsWith('client:')) {
    return { ok: false, status: 403, error: 'Administrator sign-in is required.' };
  }
  if (!hasPermission(session, 'manage_system_bridge')) {
    return { ok: false, status: 403, error: 'The system bridge is limited to the people it has been granted to. Ask the Managing Partner for access.' };
  }
  return { ok: true, session: { name: session.name, staffId: session.staffId } };
}

export type BridgeScope = 'diagnostics:write' | 'backup:read' | 'backup:download';

/**
 * `backup:read` lets a partner SEE the ranked summary and bundle list.
 * `backup:download` is separate because it hands over the whole database as a
 * file: a key issued by an older build should not silently gain the ability to
 * pull the system's records off-site the day this route was added. Keys minted
 * from now on carry it; older keys keep exactly the reach they were issued with.
 */
export const BRIDGE_KEY_SCOPES: BridgeScope[] = ['diagnostics:write', 'backup:read', 'backup:download'];

export type BridgeKeyRecord = {
  id: string;
  label: string;
  keyPrefix: string;
  scopes: BridgeScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

function db() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('The production repository is not configured.');
  return client;
}

/** `bkm_brg_` + 40 hex characters. Prefix is recognisable in logs and greppable. */
export function generateBridgeKey(): string {
  return `bkm_brg_${crypto.randomBytes(20).toString('hex')}`;
}

export function hashBridgeKey(key: string): string {
  return crypto.createHash('sha256').update(key.trim()).digest('hex');
}

export async function createBridgeKey(label: string, createdBy: string | null): Promise<{ key: string; record: BridgeKeyRecord }> {
  const key = generateBridgeKey();
  const { data, error } = await db()
    .from('bridge_keys')
    .insert({
      label: label.trim().slice(0, 120) || 'Partner system',
      key_hash: hashBridgeKey(key),
      key_prefix: key.slice(0, 12),
      scopes: BRIDGE_KEY_SCOPES,
      created_by: createdBy,
    })
    .select('id, label, key_prefix, scopes, created_at, last_used_at, revoked_at')
    .single();
  if (error) throw new Error(`Could not create the bridge key: ${error.message}`);
  return { key, record: toRecord(data) };
}

export async function listBridgeKeys(): Promise<BridgeKeyRecord[]> {
  const { data } = await db()
    .from('bridge_keys')
    .select('id, label, key_prefix, scopes, created_at, last_used_at, revoked_at')
    .order('created_at', { ascending: false });
  return (data ?? []).map(toRecord);
}

export async function revokeBridgeKey(id: string, by: string | null): Promise<void> {
  await db().from('bridge_keys').update({ revoked_at: new Date().toISOString(), revoked_by: by }).eq('id', id);
}

function toRecord(row: Record<string, unknown>): BridgeKeyRecord {
  return {
    id: String(row.id),
    label: String(row.label ?? ''),
    keyPrefix: String(row.key_prefix ?? ''),
    scopes: (row.scopes as BridgeScope[]) ?? [],
    createdAt: String(row.created_at ?? ''),
    lastUsedAt: (row.last_used_at as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
  };
}

/**
 * Check a key from an incoming request.
 *
 * Returns null for anything wrong — unknown, revoked, or of the wrong scope — and
 * deliberately does not distinguish between those to the caller. A response that
 * says "this key exists but is revoked" tells an attacker their key was real.
 */
export async function authenticateBridgeKey(raw: string | null, scope: BridgeScope, ip: string | null): Promise<{ id: string; label: string } | null> {
  if (!raw || !raw.startsWith('bkm_brg_')) return null;
  const client = db();
  const { data } = await client
    .from('bridge_keys')
    .select('id, label, scopes, revoked_at')
    .eq('key_hash', hashBridgeKey(raw))
    .maybeSingle();
  if (!data || data.revoked_at) return null;
  if (!((data.scopes as string[]) ?? []).includes(scope)) return null;

  await client.from('bridge_keys')
    .update({ last_used_at: new Date().toISOString(), last_used_ip: ip ?? null })
    .eq('id', data.id)
    .then(() => undefined, () => undefined);

  return { id: String(data.id), label: String(data.label) };
}

/* ------------------------------------------------------------------ backup */

/**
 * Tables that must never leave this system in a bundle, even hashed.
 *
 * `vault` holds provider secrets; `mail_credentials` holds encrypted refresh
 * tokens; the bridge tables hold their own key hashes. A backup is meant to be
 * restored, not to be a way to take the whole system's credentials off-site.
 */
const NEVER_EXPORT: Record<string, string[]> = {
  mail_credentials: ['refresh_token_ciphertext', 'iv', 'auth_tag'],
  bridge_keys: ['key_hash'],
};

const EXCLUDED_TABLES = new Set(['mail_credentials', 'bridge_keys', 'bridge_backups', 'bridge_diagnostics']);

export type BackupManifest = {
  version: 2;
  createdAt: string;
  project: string;
  tables: Array<{ name: string; rows: number; bytes: number; redacted: string[] }>;
  functions: string[];
  storageObjects: Array<{ bucket: string; path: string; size: number | null }>;
  /** Everything this bundle could NOT capture. Empty is the only good value. */
  incomplete: string[];
  rowCount: number;
};

const PAGE = 1000;

/**
 * Build the bundle.
 *
 * Read in pages rather than one select: a table with 500k rows would otherwise
 * exceed the statement timeout halfway through and produce a silently partial
 * backup. If a page fails, the table is marked incomplete and the bundle keeps
 * going — a partial backup that says which parts are missing is usable, a
 * partial backup that claims completeness is a trap.
 */
export async function buildBackup(options: { project?: string } = {}): Promise<{ bundle: Record<string, unknown>; manifest: BackupManifest }> {
  const client = db();
  const createdAt = new Date().toISOString();

  const { data: tableRows, error: tableError } = await client.rpc('bridge_table_list');
  if (tableError) throw new Error(`Could not list tables: ${tableError.message}`);
  const names = ((tableRows ?? []) as Array<{ name: string }>).map((row) => row.name).filter((name) => !EXCLUDED_TABLES.has(name));

  const tables: Record<string, unknown[]> = {};
  const manifestTables: BackupManifest['tables'] = [];
  const incomplete: string[] = [];

  for (const name of names) {
    const rows: unknown[] = [];
    const redacted = NEVER_EXPORT[name] ?? [];
    let offset = 0;
    let failed = false;

    for (;;) {
      const { data, error } = await client.from(name).select('*').range(offset, offset + PAGE - 1);
      if (error) {
        failed = true;
        incomplete.push(`${name}: ${error.message} (captured ${rows.length} rows before the failure)`);
        break;
      }
      const page = (data ?? []) as Record<string, unknown>[];
      rows.push(...page.map((row) => redact(row, redacted)));
      if (page.length < PAGE) break;
      offset += PAGE;
      if (offset > 200_000) { incomplete.push(`${name}: stopped at 200,000 rows`); break; }
    }

    tables[name] = rows;
    manifestTables.push({
      name,
      rows: rows.length,
      bytes: JSON.stringify(rows).length,
      redacted: failed ? [...redacted, 'INCOMPLETE TABLE'] : redacted,
    });
  }

  // Functions and triggers are part of the system: a restore that has the data but
  // not the leave rules is not a restore.
  let functions: string[] = [];
  const { data: fnRows, error: fnError } = await client.rpc('bridge_function_source');
  if (fnError) incomplete.push(`functions: ${fnError.message}`);
  else functions = ((fnRows ?? []) as Array<{ source: string }>).map((row) => row.source);

  // Storage: list what exists. Downloading every object would blow the 60-second
  // function budget on a real bucket, so the manifest records the objects and the
  // restore reads this list to fetch them. That limitation is stated in the bundle.
  const storageObjects: BackupManifest['storageObjects'] = [];
  const { data: buckets } = await client.storage.listBuckets();
  for (const bucket of buckets ?? []) {
    const { data: files, error } = await client.storage.from(bucket.name).list('', { limit: 1000 });
    if (error) { incomplete.push(`storage/${bucket.name}: ${error.message}`); continue; }
    for (const file of files ?? []) {
      storageObjects.push({ bucket: bucket.name, path: file.name, size: (file.metadata as { size?: number } | null)?.size ?? null });
    }
  }
  if (storageObjects.length) {
    incomplete.push(
      `storage: ${storageObjects.length} object(s) are listed but their contents are not in this bundle. ` +
      'Restoring file bytes needs a separate download from the source bucket.',
    );
  }

  const rowCount = manifestTables.reduce((sum, table) => sum + table.rows, 0);
  const manifest: BackupManifest = {
    version: 2,
    createdAt,
    project: options.project ?? 'bkm/pdtcciudkolyegaianaa',
    tables: manifestTables,
    functions,
    storageObjects,
    incomplete,
    rowCount,
  };

  const bundle = {
    $schema: 'bkm-backup/v2',
    manifest,
    tables,
    functions,
  };

  return { bundle, manifest };
}

function redact(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  if (!columns.length) return row;
  const copy = { ...row };
  for (const column of columns) if (column in copy) copy[column] = '[redacted]';
  return copy;
}

export async function storeBackup(bundle: Record<string, unknown>, manifest: BackupManifest, createdBy: string | null, reason: string | null) {
  const client = db();
  const bytes = Buffer.from(JSON.stringify(bundle), 'utf8');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const stamp = manifest.createdAt.replace(/[:.]/g, '-');
  const path = `bkm-${stamp}.json.gz`;
  const { gzipSync } = await import('node:zlib');
  const compressed = gzipSync(bytes);

  const upload = await client.storage.from('system-backups').upload(path, compressed, {
    contentType: 'application/gzip',
    upsert: false,
  });
  // A missing bucket is a configuration problem, and saying so is more useful
  // than a stack trace in a cron log.
  if (upload.error) {
    throw new Error(
      upload.error.message.includes('not found')
        ? 'The storage bucket "system-backups" does not exist. Create it (private) before taking a backup.'
        : `Could not store the bundle: ${upload.error.message}`,
    );
  }

  const { data, error } = await client.from('bridge_backups').insert({
    created_by: createdBy,
    reason,
    table_count: manifest.tables.length,
    row_count: manifest.rowCount,
    byte_size: compressed.length,
    sha256,
    incomplete: manifest.incomplete,
    storage_path: path,
  }).select('id, created_at, table_count, row_count, byte_size, sha256, incomplete, storage_path').single();
  if (error) throw new Error(`Could not record the backup: ${error.message}`);
  return { row: data, sha256, path, compressed: compressed.length, uncompressed: bytes.length };
}

export async function listBackups() {
  const { data } = await db()
    .from('bridge_backups')
    .select('id, created_at, reason, table_count, row_count, byte_size, sha256, incomplete, storage_path, downloaded_at')
    .order('created_at', { ascending: false })
    .limit(30);
  return data ?? [];
}

/**
 * A download link good for five minutes.
 *
 * Signed rather than public: the bundle is the whole company's data, and a URL
 * that works forever is a copy that never gets accounted for. `downloaded_at` is
 * stamped so the screen can show when a copy last left the building.
 */
export async function signBackupDownload(id: string) {
  const client = db();
  const { data: row } = await client.from('bridge_backups').select('storage_path').eq('id', id).maybeSingle();
  if (!row?.storage_path) return null;
  const { data, error } = await client.storage.from('system-backups').createSignedUrl(row.storage_path as string, 300);
  if (error || !data?.signedUrl) return null;
  await client.from('bridge_backups').update({ downloaded_at: new Date().toISOString() }).eq('id', id).then(() => undefined, () => undefined);
  return { url: data.signedUrl, expiresInSeconds: 300 };
}

/* ------------------------------------------------------------- diagnostics */

export type IncomingIssue = {
  id?: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | string;
  area?: string;
  title: string;
  detail?: string;
  firstSeen?: string;
  count?: number;
  route?: string;
  stack?: string;
};

export type DiagnosticsReport = {
  source?: string;
  environment?: string;
  summary?: Record<string, unknown>;
  issues?: IncomingIssue[];
};

export async function recordDiagnostics(report: DiagnosticsReport) {
  const issues = (report.issues ?? []).slice(0, 200).map((issue) => ({
    ...issue,
    // Stacks are useful and also can carry tokens in a URL. Trimmed, not trusted.
    stack: issue.stack ? String(issue.stack).slice(0, 4000) : undefined,
  }));
  const { data, error } = await db().from('bridge_diagnostics').insert({
    source: String(report.source ?? 'agentplus').slice(0, 80),
    environment: report.environment ? String(report.environment).slice(0, 80) : null,
    summary: report.summary ?? {},
    issues,
  }).select('id, reported_at').single();
  if (error) throw new Error(`Could not store the report: ${error.message}`);

  return { id: data.id, reportedAt: data.reported_at, stored: issues.length };
}

/**
 * Turn raw issues into the four things worth acting on.
 *
 * The point of the report is not to list everything but to say what to tackle
 * first, so each issue is ranked by severity and by how often it happened. The
 * ordering is the deliverable.
 */
export function summariseDiagnostics(rows: Array<{ reported_at: string; source: string; summary: Record<string, unknown>; issues: IncomingIssue[] }>) {
  const weight: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const seen = new Map<string, { title: string; severity: string; area: string; occurrences: number; lastSeen: string; detail: string }>();

  for (const row of rows) {
    for (const issue of row.issues ?? []) {
      const key = `${issue.title}::${issue.area ?? ''}`;
      const existing = seen.get(key);
      const occurrences = Number(issue.count ?? 1);
      if (existing) {
        existing.occurrences += occurrences;
        if (row.reported_at > existing.lastSeen) existing.lastSeen = row.reported_at;
      } else {
        seen.set(key, {
          title: issue.title,
          severity: issue.severity ?? 'medium',
          area: issue.area ?? 'unknown',
          occurrences,
          lastSeen: row.reported_at,
          detail: issue.detail ?? '',
        });
      }
    }
  }

  const ordered = Array.from(seen.values())
    .sort((a, b) => (weight[a.severity] ?? 9) - (weight[b.severity] ?? 9) || b.occurrences - a.occurrences)
    .slice(0, 40);

  /* A report is a claim, not a fact, and this list has to say so.
   *
   * On 9 December this panel showed six issues, three of them "critical". Every
   * one was false or already fixed: two named modules that do not exist in this
   * codebase (`/api/payments/dispatch`, a weekly report renderer), the invoice
   * PDF crash had been guarded, the duplicate-client creation had been made
   * impossible in the database function, and the rest were load-test traffic and
   * a connectivity proof from a verification script.
   *
   * Nothing here can prove an issue is still real — only the code can. What it
   * can do is stop calling an unverified claim "critical": each entry now says
   * how long ago it was seen and how often it has been re-reported since, so a
   * single loud report from a stranger reads differently from something that
   * keeps happening this week.
   */
  const now = Date.now();
  return ordered.map((issue) => {
    const ageDays = (now - new Date(issue.lastSeen).getTime()) / 86_400_000;
    return {
      ...issue,
      ageDays: Math.max(0, Math.round(ageDays * 10) / 10),
      // Re-reported inside the last two days means it is worth looking at today.
      // Older than a week means it is history until the partner says otherwise.
      stillLive: ageDays <= 2,
      stale: ageDays > 7,
      unverified: true,
    };
  });
}

/**
 * Forget reports.
 *
 * The diagnostic feed had no way to shed anything: five reports from testing sat
 * in it for ever, and every one of them was shown to the Managing Partner as a
 * current problem. Clearing is deliberate and recorded — the row is deleted, but
 * an audit entry says who cleared it and how many issues went.
 */
export async function clearDiagnostics(input: { before?: string; ids?: string[]; clearedBy: string | null; clearedByName: string }) {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('The database is not configured.');

  let query = admin.from('bridge_diagnostics').select('id, issues');
  if (input.ids?.length) query = query.in('id', input.ids);
  else if (input.before) query = query.lte('reported_at', input.before);

  const { data, error } = await query;
  if (error) throw new Error(`The reports could not be read: ${error.message}`);
  const rows = (data ?? []) as Array<{ id: string; issues: unknown[] }>;
  if (!rows.length) return { cleared: 0, issues: 0 };

  const issueCount = rows.reduce((total, row) => total + (Array.isArray(row.issues) ? row.issues.length : 0), 0);
  const { error: deleteError } = await admin
    .from('bridge_diagnostics')
    .delete()
    .in('id', rows.map((row) => row.id));
  if (deleteError) throw new Error(`The reports could not be cleared: ${deleteError.message}`);

  await admin.from('audit_events').insert({
    actor_id: input.clearedBy,
    actor_name: input.clearedByName,
    actor_role: 'CEO / Managing Partner',
    action: 'clear_bridge_diagnostics',
    target_type: 'System bridge',
    target_id: null,
    detail: `Cleared ${rows.length} diagnostic report(s) and ${issueCount} issue(s) from the partner feed`,
    severity: 'change',
  }).then(() => undefined, () => undefined);

  return { cleared: rows.length, issues: issueCount };
}
