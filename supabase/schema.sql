-- ==============================================================================
-- LinkedIn AI Data Extractor — Supabase / PostgreSQL Schema
-- Run this in Supabase SQL Editor (Dashboard -> SQL Editor -> New Query)
-- ==============================================================================

create extension if not exists pgcrypto;

-- 1. Raw captured LinkedIn posts (deduplicated before calling AI)
create table if not exists public.raw_posts (
  id uuid primary key default gen_random_uuid(),
  post_urn text unique,
  post_url text not null,
  content_hash text not null unique,
  author_name text,
  author_url text,
  author_headline text,
  post_text text not null default '',
  image_count integer not null default 0,
  captured_by text,
  captured_mode text not null default 'click', -- click | direct_url | auto_scroll
  requested_focus text not null default 'all',
  status text not null default 'processed',  -- queued | processed | failed
  captured_at timestamptz not null default now()
);

create index if not exists idx_raw_posts_captured_at on public.raw_posts (captured_at desc);
create index if not exists idx_raw_posts_post_urn on public.raw_posts (post_urn) where post_urn is not null;

-- 2. Structured AI extraction saving ALL details present in text + flyers
create table if not exists public.extracted_records (
  id uuid primary key default gen_random_uuid(),
  raw_post_id uuid not null unique references public.raw_posts(id) on delete cascade,
  entity_dedup_key text not null,
  primary_category text not null,
  categories text[] not null default '{}',
  matches_requested_focus boolean not null default true,
  confidence numeric(4, 3) not null default 0.0,
  title text not null,
  summary text not null,
  flyer_ocr_text text,
  organization_names text[] not null default '{}',
  emails text[] not null default '{}',
  phones_e164 text[] not null default '{}',
  locations text[] not null default '{}',
  hashtags text[] not null default '{}',
  skills_and_technologies text[] not null default '{}',
  full_payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_extracted_primary_category on public.extracted_records (primary_category);
create index if not exists idx_extracted_dedup_key on public.extracted_records (entity_dedup_key);
create index if not exists idx_extracted_emails_gin on public.extracted_records using gin (emails);
create index if not exists idx_extracted_phones_gin on public.extracted_records using gin (phones_e164);
create index if not exists idx_extracted_payload_gin on public.extracted_records using gin (full_payload);

-- 3. Gemini Free Tier API call telemetry (tokens, latency, errors)
create table if not exists public.extraction_runs (
  id uuid primary key default gen_random_uuid(),
  raw_post_id uuid references public.raw_posts(id) on delete set null,
  model text not null,
  latency_ms integer not null,
  input_tokens integer,
  output_tokens integer,
  success boolean not null default true,
  error_message text,
  created_at timestamptz not null default now()
);

create index if not exists idx_extraction_runs_created_at on public.extraction_runs (created_at desc);

-- 4. Unified view for easy browsing in Supabase Table Editor
create or replace view public.v_posts_full as
select
  rp.id,
  rp.post_urn,
  rp.post_url,
  rp.author_name,
  rp.author_url,
  rp.captured_by,
  rp.captured_mode,
  rp.requested_focus,
  rp.captured_at,
  rp.post_text,
  er.primary_category,
  er.categories,
  er.matches_requested_focus,
  er.confidence,
  er.title,
  er.summary,
  er.organization_names,
  er.emails,
  er.phones_e164,
  er.locations,
  er.skills_and_technologies,
  er.hashtags,
  er.flyer_ocr_text,
  er.full_payload,
  er.entity_dedup_key
from public.raw_posts rp
join public.extracted_records er on er.raw_post_id = rp.id
order by rp.captured_at desc;
