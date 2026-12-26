-- 054 — Document register upgrade (Module C)
--
-- Extends the upload register with classification, confidence, a review
-- status, duplicate detection (checksum), the source of the file, and a link
-- to a checklist item. On upload the parser reads the file, a classification
-- call returns document type / probable client / period / confidence / issues,
-- and rules in code add duplicate, unreadable, wrong-client and missing-period
-- flags. Anything below the confidence threshold or carrying an issue lands in
-- the review queue; staff approve, reclassify or flag it. Nothing is
-- overwritten automatically.

-- 1. Classification columns on the upload register -------------------------
alter table public.document_extractions
  add column if not exists document_type text,
  add column if not exists classification text,
  add column if not exists client_match uuid references public.clients(id) on delete set null,
  add column if not exists period text,
  add column if not exists confidence numeric,
  add column if not exists review_status text not null default 'needs_review'
    check (review_status in ('filed', 'needs_review', 'broken')),
  add column if not exists issues jsonb not null default '[]'::jsonb,
  add column if not exists checksum text,
  add column if not exists source text not null default 'upload'
    check (source in ('upload', 'email_attachment')),
  add column if not exists linked_checklist_item uuid references public.document_request_items(id) on delete set null,
  add column if not exists reviewed_by uuid references public.profiles(id) on delete set null,
  add column if not exists reviewed_at timestamptz;

-- The separate documents register gets the same classification surface so a
-- document filed against a client/engagement carries the same review state.
alter table public.documents
  add column if not exists classification text,
  add column if not exists client_match uuid references public.clients(id) on delete set null,
  add column if not exists period text,
  add column if not exists confidence numeric,
  add column if not exists review_status text not null default 'needs_review'
    check (review_status in ('filed', 'needs_review', 'broken')),
  add column if not exists issues jsonb not null default '[]'::jsonb,
  add column if not exists checksum text,
  add column if not exists source text not null default 'upload'
    check (source in ('upload', 'email_attachment')),
  add column if not exists linked_checklist_item uuid references public.document_request_items(id) on delete set null,
  add column if not exists reviewed_by uuid references public.profiles(id) on delete set null,
  add column if not exists reviewed_at timestamptz;

-- 2. A small config table for the configurable confidence threshold ----------
create table if not exists public.bkm_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

insert into public.bkm_config (key, value) values ('document_confidence_threshold', '0.7')
on conflict (key) do nothing;

-- 3. Indexes -----------------------------------------------------------------
create index if not exists document_extractions_review_idx on public.document_extractions(review_status);
create index if not exists document_extractions_checksum_idx on public.document_extractions(checksum) where checksum is not null;
create index if not exists document_extractions_client_match_idx on public.document_extractions(client_match);
create index if not exists documents_review_idx on public.documents(review_status);
create index if not exists documents_checksum_idx on public.documents(checksum) where checksum is not null;

-- 4. RLS ----------------------------------------------------------------------
alter table public.bkm_config enable row level security;
drop policy if exists "config read" on public.bkm_config;
create policy "config read" on public.bkm_config
  for select to authenticated using (
    public.current_user_has_permission('view_documents')
    or public.current_user_has_permission('manage_documents')
  );

-- Document extractions: read for document-visibility holders; the review write
-- path is service-role only (the API writes through the admin client), with the
-- authenticated policies kept permissive for read and own-approval.
drop policy if exists "permissioned users can read document extractions" on public.document_extractions;
create policy "document extractions read" on public.document_extractions
  for select to authenticated using (
    public.current_user_has_permission('view_documents')
    or public.current_user_has_permission('manage_documents')
    or public.current_user_has_permission('view_engagements')
  );
drop policy if exists "document extractions manage" on public.document_extractions;
create policy "document extractions manage" on public.document_extractions
  for all to authenticated using (public.current_user_has_permission('manage_documents'))
  with check (public.current_user_has_permission('manage_documents'));

-- Documents register follows the same read pattern.
drop policy if exists "authenticated users can read documents" on public.documents;
create policy "documents register read" on public.documents
  for select to authenticated using (
    public.current_user_has_permission('view_documents')
    or public.current_user_has_permission('manage_documents')
    or public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_clients')
  );
