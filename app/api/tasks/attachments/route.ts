import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * Task attachments.
 *
 * Files live in the private `task-files` bucket under `<task id>/<filename>`,
 * which is what lets the storage policy reuse the task-visibility rule. Nothing
 * here hands out a permanent URL: a signed link is minted per request and
 * expires, because a leaked permanent URL would outlive the person's access to
 * the task.
 */

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/plain',
  'image/png',
  'image/jpeg',
  'application/zip',
]);

/** Keep the stored name readable but never let it escape the task folder. */
function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'file').slice(0, 120);
}

export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'Send the file as multipart form data.' }, { status: 400 });

  const taskId = String(form.get('taskId') ?? '');
  const file = form.get('file');
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return NextResponse.json({ error: 'A task is required.' }, { status: 400 });
  if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a file to attach.' }, { status: 400 });

  if (file.size === 0) return NextResponse.json({ error: 'That file is empty.' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Files must be 10 MB or smaller.' }, { status: 413 });
  if (file.type && !ALLOWED.has(file.type)) {
    return NextResponse.json({ error: 'That file type is not accepted. Use PDF, Word, Excel, CSV, text, an image, or a zip.' }, { status: 415 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Storage is not configured.' }, { status: 503 });

  // The visibility question is asked before the write, so a failed upload
  // cannot leave an orphan object the uploader can no longer see.
  const { data: task } = await admin.from('tasks').select('id, title, assigned_to, created_by').eq('id', taskId).maybeSingle();
  if (!task) return NextResponse.json({ error: 'That task no longer exists.' }, { status: 404 });

  const me = session.staffId ?? session.account;
  const canAttach = session.isAdmin
    || session.permissions.includes('manage_tasks')
    || session.permissions.includes('edit_team_tasks')
    || task.assigned_to === me
    || task.created_by === me;
  if (!canAttach) return NextResponse.json({ error: 'You can only attach files to a task you can edit.' }, { status: 403 });

  const name = safeName(file.name);
  const path = `${taskId}/${Date.now()}-${name}`;
  const buffer = Buffer.from(await file.arrayBuffer());

  const { error: uploadError } = await admin.storage.from('task-files').upload(path, buffer, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  });
  if (uploadError) return NextResponse.json({ error: `The file could not be uploaded: ${uploadError.message}` }, { status: 500 });

  const { data: row } = await admin.from('tasks').select('attachments').eq('id', taskId).maybeSingle();
  const existing = Array.isArray(row?.attachments) ? (row.attachments as Record<string, unknown>[]) : [];
  const entry = {
    name,
    path,
    size: file.size,
    type: file.type || 'application/octet-stream',
    uploadedBy: me,
    uploadedAt: new Date().toISOString(),
  };
  const next = [...existing, entry].slice(-20);
  const { error: rowError } = await admin.from('tasks').update({ attachments: next, updated_at: new Date().toISOString() }).eq('id', taskId);
  if (rowError) {
    // Undo the object rather than leave a file nothing points at.
    await admin.storage.from('task-files').remove([path]).catch(() => undefined);
    return NextResponse.json({ error: 'The attachment could not be recorded.' }, { status: 500 });
  }

  return NextResponse.json({ message: `${name} attached.`, attachment: entry, attachments: next });
}

/** Mint a short-lived link, because the bucket is private. */
export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const url = new URL(request.url);
  const taskId = url.searchParams.get('taskId') ?? '';
  const path = url.searchParams.get('path') ?? '';
  if (!path.startsWith(`${taskId}/`)) {
    return NextResponse.json({ error: 'That attachment does not belong to this task.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Storage is not configured.' }, { status: 503 });

  const { data: task } = await admin.from('tasks').select('id, assigned_to, created_by, engagement_id, department_id').eq('id', taskId).maybeSingle();
  if (!task) return NextResponse.json({ error: 'That task no longer exists.' }, { status: 404 });

  const me = session.staffId ?? session.account;
  const canSee = session.isAdmin
    || session.permissions.includes('manage_tasks')
    || session.permissions.includes('edit_team_tasks')
    || task.assigned_to === me
    || task.created_by === me;
  if (!canSee) return NextResponse.json({ error: 'You do not have access to that file.' }, { status: 403 });

  const { data, error } = await admin.storage.from('task-files').createSignedUrl(path, 60);
  if (error || !data?.signedUrl) {
    return NextResponse.json({ error: 'That file is no longer available.' }, { status: 404 });
  }
  return NextResponse.json({ url: data.signedUrl, expiresInSeconds: 60 });
}

/** Remove an attachment from a task and from storage together. */
export async function DELETE(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const taskId = String(body.taskId ?? '');
  const path = String(body.path ?? '');
  if (!path.startsWith(`${taskId}/`)) return NextResponse.json({ error: 'That attachment does not belong to this task.' }, { status: 400 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Storage is not configured.' }, { status: 503 });

  const { data: task } = await admin.from('tasks').select('id, status, assigned_to, created_by, attachments').eq('id', taskId).maybeSingle();
  if (!task) return NextResponse.json({ error: 'That task no longer exists.' }, { status: 404 });
  if (task.status === 'Completed') {
    return NextResponse.json({ error: 'This task is completed; its files are part of the record.' }, { status: 400 });
  }

  const me = session.staffId ?? session.account;
  const canRemove = session.isAdmin || session.permissions.includes('manage_tasks') || session.permissions.includes('edit_team_tasks') || task.assigned_to === me || task.created_by === me;
  if (!canRemove) return NextResponse.json({ error: 'You can only remove files from a task you can edit.' }, { status: 403 });

  await admin.storage.from('task-files').remove([path]).catch(() => undefined);
  const existing = Array.isArray(task.attachments) ? (task.attachments as { path?: string }[]) : [];
  const next = existing.filter((entry) => entry.path !== path);
  await admin.from('tasks').update({ attachments: next, updated_at: new Date().toISOString() }).eq('id', taskId);

  return NextResponse.json({ message: 'Attachment removed.', attachments: next });
}
