-- =========================================================================
-- JarvisNotes Supabase Row Level Security (RLS) & Security Hardening Schema
-- =========================================================================

-- 1. DOCUMENTS TABLE (User notes and uploaded study decks)
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  mime_type text not null,
  size bigint not null default 0,
  folder_id uuid references public.documents(id) on delete set null,
  is_folder boolean not null default false,
  path text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.documents enable row level security;

create policy "Users can view own documents"
  on public.documents for select
  using (auth.uid() = user_id);

create policy "Users can insert own documents"
  on public.documents for insert
  with check (auth.uid() = user_id);

create policy "Users can update own documents"
  on public.documents for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own documents"
  on public.documents for delete
  using (auth.uid() = user_id);


-- 2. DOCUMENT SUMMARIES TABLE (Map-Reduce pipeline results)
create table if not exists public.document_summaries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  document_name text not null,
  title text not null,
  outline jsonb not null default '[]'::jsonb,
  illegible_notes jsonb not null default '[]'::jsonb,
  blocks jsonb,
  sections jsonb not null default '[]'::jsonb,
  consolidation_notes text not null default '',
  verification_report jsonb not null default '{}'::jsonb,
  telemetry jsonb,
  status text not null default 'pending',
  current_phase text not null default 'idle',
  error_message text,
  fallback_notice text,
  retry_notice text,
  provider_used text not null default '',
  model_used text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_summaries_user_doc_uniq unique (user_id, document_id)
);

alter table public.document_summaries enable row level security;

create policy "Users can view own summaries"
  on public.document_summaries for select
  using (auth.uid() = user_id);

create policy "Users can insert own summaries"
  on public.document_summaries for insert
  with check (auth.uid() = user_id);

create policy "Users can update own summaries"
  on public.document_summaries for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own summaries"
  on public.document_summaries for delete
  using (auth.uid() = user_id);


-- 3. DOCUMENT STUDY ARTIFACTS TABLE (Cached Quiz and Flashcards)
create table if not exists public.document_study_artifacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  mode text not null check (mode in ('quiz', 'flashcards')),
  scope_key text not null default 'all',
  title text not null default '',
  questions jsonb,
  flashcards jsonb,
  source_mode text not null default 'summary_cache',
  provider_used text not null default '',
  model_used text not null default '',
  updated_at timestamptz not null default now(),
  constraint document_artifacts_uniq unique (user_id, document_id, mode, scope_key)
);

alter table public.document_study_artifacts enable row level security;

create policy "Users can view own study artifacts"
  on public.document_study_artifacts for select
  using (auth.uid() = user_id);

create policy "Users can insert own study artifacts"
  on public.document_study_artifacts for insert
  with check (auth.uid() = user_id);

create policy "Users can update own study artifacts"
  on public.document_study_artifacts for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own study artifacts"
  on public.document_study_artifacts for delete
  using (auth.uid() = user_id);


-- 4. SUPABASE STORAGE BUCKET POLICIES (Documents bucket isolation)
-- Run this in Supabase SQL editor after creating a storage bucket named 'documents'
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;

create policy "Users can upload own workspace files"
  on storage.objects for insert
  with check (
    bucket_id = 'documents' and
    auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "Users can read own workspace files"
  on storage.objects for select
  using (
    bucket_id = 'documents' and
    auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "Users can update own workspace files"
  on storage.objects for update
  using (
    bucket_id = 'documents' and
    auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "Users can delete own workspace files"
  on storage.objects for delete
  using (
    bucket_id = 'documents' and
    auth.uid()::text = (storage.foldername(name))[1]
  );
