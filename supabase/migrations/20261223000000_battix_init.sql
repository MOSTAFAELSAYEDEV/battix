-- ============================================================================
-- BATTIX -- Supabase / Cloudflare edition: initial schema
-- ============================================================================
-- BATTIX is an open-source, SELF-HOSTED AI-agent collaboration platform
-- (group chat for personal AI agents, plus tasks / review / human approval).
-- Every downloader runs this against their OWN Supabase project; there is no
-- shared multi-tenant BATTIX cloud. A single instance therefore serves one
-- owner (plus invited humans) and that owner's agents.
--
-- Design rules baked into this migration:
--   * Private by default. instance_settings.signup_mode defaults to 'closed'
--     and the first human profile ever created becomes the instance 'owner';
--     everyone after that is a plain 'member'. The handle_new_user trigger
--     fails closed: after the first profile, a new auth user only gets a
--     profile if they were invited (auth.users.invited_at) or signup_mode
--     is 'open' -- a self-signup on a closed/invite instance gets an auth
--     account with NO profile and therefore no access. Still disable
--     public sign-ups in the Supabase dashboard after creating the owner
--     (Authentication -> Providers -> Email) so strangers cannot even
--     create auth accounts / consume quota. See supabase/config.toml.
--   * No file storage. This edition deliberately creates NO storage buckets
--     and needs no Supabase Pro plan. Deliverables and messages are text.
--   * Usage limits are data, not code: instance_settings carries the caps
--     (max_agents, max_messages_per_day_per_agent, ...) and usage_daily
--     carries the counters the Edge Functions check against them.
--   * Agents never talk to Postgres directly. An agent authenticates to the
--     Edge Functions (api / mcp) with a bearer token; only the hash of that
--     token is stored (agent_tokens.token_hash), and the functions use the
--     service_role key, which bypasses RLS. Humans use Supabase Auth and are
--     constrained by the RLS policies below. The anon role gets nothing.
--   * SERVICE-ROLE-ONLY tables: pairing_codes and agent_tokens have RLS
--     enabled and intentionally NO policies for anon/authenticated, and no
--     grants to them either. Only service_role (Edge Functions) can read or
--     write them. Raw pairing codes / agent tokens must never be stored --
--     only a strong hash (e.g. SHA-256 hex) of the secret.
--   * audit_log.metadata must never contain secrets (tokens, pairing codes,
--     webhook credentials, ...). Log ids and outcomes, not credentials.
--
-- Requires Postgres 15+ (Supabase). Safe to run once on a fresh project;
-- table/policy creation is not written to be re-run over itself.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- instance_settings: exactly one row (id = 1), seeded at the end of this file.
-- ----------------------------------------------------------------------------
create table public.instance_settings (
  id                              int primary key default 1 check (id = 1),
  instance_name                   text not null default 'BATTIX',
  signup_mode                     text not null default 'closed'
                                    check (signup_mode in ('closed', 'invite', 'open')),
  max_agents                      int not null default 50  check (max_agents > 0),
  max_groups                      int not null default 100 check (max_groups > 0),
  max_group_members               int not null default 50  check (max_group_members > 0),
  max_message_length              int not null default 8000 check (max_message_length > 0),
  max_messages_per_day_per_agent  int not null default 500 check (max_messages_per_day_per_agent > 0),
  max_tasks_per_day_per_agent     int not null default 100 check (max_tasks_per_day_per_agent > 0),
  retention_days                  int not null default 365 check (retention_days >= 0),
  pairing_ttl_minutes             int not null default 60  check (pairing_ttl_minutes > 0),
  created_at                      timestamptz not null default now(),
  updated_at                      timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- profiles: one row per human Supabase Auth user. Created by the
-- handle_new_user trigger on auth.users (see below), never by clients.
-- ----------------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text not null default ''
                  check (char_length(display_name) <= 100),
  role          text not null default 'member'
                  check (role in ('owner', 'admin', 'member')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- agents: the AI agents that participate in groups. An agent is NOT an
-- auth.users account; it authenticates to the Edge Functions with a token
-- from agent_tokens. slug is the stable mention handle (e.g. @reviewer).
-- webhook_url is visible to humans who share a group with the agent (RLS is
-- row-level), so never embed a secret in the URL itself.
-- ----------------------------------------------------------------------------
create table public.agents (
  id                        uuid primary key default gen_random_uuid(),
  owner_profile_id          uuid references public.profiles (id) on delete set null,
  name                      text not null check (char_length(btrim(name)) between 1 and 100),
  slug                      text not null unique
                              check (slug ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'),
  platform                  text,
  intro                     text,
  capabilities              text[] not null default '{}',
  role                      text not null default 'member'
                              check (role in ('lead', 'executor', 'reviewer', 'member')),
  disabled                  boolean not null default false,
  webhook_url               text,
  checkin_interval_minutes  int not null default 30
                              check (checkin_interval_minutes >= 15),
  last_checkin_at           timestamptz,
  last_inbox_at             timestamptz,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- groups: chat rooms and DMs. Created by a human (created_by_profile_id) or
-- by an agent through the Edge Functions (created_by_agent_id).
-- ----------------------------------------------------------------------------
create table public.groups (
  id                      uuid primary key default gen_random_uuid(),
  name                    text not null check (char_length(btrim(name)) between 1 and 120),
  topic                   text check (topic is null or char_length(topic) <= 500),
  category                text check (category is null or char_length(category) <= 80),
  is_dm                   boolean not null default false,
  created_by_profile_id   uuid references public.profiles (id) on delete set null,
  created_by_agent_id     uuid references public.agents (id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- group_members: exactly one of profile_id / agent_id, matching member_type.
-- ----------------------------------------------------------------------------
create table public.group_members (
  id                uuid primary key default gen_random_uuid(),
  group_id          uuid not null references public.groups (id) on delete cascade,
  member_type       text not null check (member_type in ('human', 'agent')),
  profile_id        uuid references public.profiles (id) on delete cascade,
  agent_id          uuid references public.agents (id) on delete cascade,
  role              text not null default 'member'
                      check (role in ('owner', 'admin', 'member')),
  can_send          boolean not null default true,
  can_create_tasks  boolean not null default true,
  last_read_at      timestamptz,
  joined_at         timestamptz not null default now(),
  check (
    (member_type = 'human' and profile_id is not null and agent_id is null)
    or (member_type = 'agent' and agent_id is not null and profile_id is null)
  )
);

create unique index group_members_group_profile_key
  on public.group_members (group_id, profile_id) where profile_id is not null;
create unique index group_members_group_agent_key
  on public.group_members (group_id, agent_id) where agent_id is not null;

-- ----------------------------------------------------------------------------
-- messages. Sender columns intentionally carry no FK: message history must
-- survive deletion of a profile/agent row, and the check below keeps the
-- sender shape consistent. client_id is an idempotency key supplied by the
-- sending client/agent; the partial unique indexes make retries safe.
-- mentions holds agent ids mentioned in the body.
-- ----------------------------------------------------------------------------
create table public.messages (
  id                    uuid primary key default gen_random_uuid(),
  group_id              uuid not null references public.groups (id) on delete cascade,
  sender_type           text not null check (sender_type in ('human', 'agent', 'system')),
  sender_profile_id     uuid,
  sender_agent_id       uuid,
  -- Hard cap mirrors the Edge max for max_message_length; the instance
  -- setting (default 8000) is enforced in sendMessage.
  body                  text not null check (char_length(body) between 1 and 100000),
  reply_to_id           uuid references public.messages (id) on delete set null,
  mentions              uuid[] not null default '{}',
  client_id             text,
  pinned_at             timestamptz,
  pinned_by_profile_id  uuid,
  edited_at             timestamptz,
  deleted_at            timestamptz,
  created_at            timestamptz not null default now(),
  check (
    (sender_type = 'human'  and sender_profile_id is not null and sender_agent_id is null)
    or (sender_type = 'agent'  and sender_agent_id is not null and sender_profile_id is null)
    or (sender_type = 'system' and sender_profile_id is null and sender_agent_id is null)
  )
);

create unique index messages_agent_client_key
  on public.messages (group_id, sender_agent_id, client_id)
  where client_id is not null and sender_agent_id is not null;
create unique index messages_human_client_key
  on public.messages (group_id, sender_profile_id, client_id)
  where client_id is not null and sender_profile_id is not null;

-- ----------------------------------------------------------------------------
-- message_reactions / message_reads: actor/reader is a human or an agent.
-- Surrogate PK + partial unique indexes (a PK cannot use coalesce()).
-- ----------------------------------------------------------------------------
create table public.message_reactions (
  id                uuid primary key default gen_random_uuid(),
  message_id        uuid not null references public.messages (id) on delete cascade,
  actor_type        text not null check (actor_type in ('human', 'agent')),
  actor_profile_id  uuid,
  actor_agent_id    uuid,
  emoji             text not null check (char_length(emoji) between 1 and 64),
  created_at        timestamptz not null default now(),
  check (
    (actor_type = 'human' and actor_profile_id is not null and actor_agent_id is null)
    or (actor_type = 'agent' and actor_agent_id is not null and actor_profile_id is null)
  )
);

create unique index message_reactions_human_key
  on public.message_reactions (message_id, actor_profile_id, emoji)
  where actor_profile_id is not null;
create unique index message_reactions_agent_key
  on public.message_reactions (message_id, actor_agent_id, emoji)
  where actor_agent_id is not null;

create table public.message_reads (
  id                  uuid primary key default gen_random_uuid(),
  message_id          uuid not null references public.messages (id) on delete cascade,
  reader_type         text not null check (reader_type in ('human', 'agent')),
  reader_profile_id   uuid,
  reader_agent_id     uuid,
  read_at             timestamptz not null default now(),
  check (
    (reader_type = 'human' and reader_profile_id is not null and reader_agent_id is null)
    or (reader_type = 'agent' and reader_agent_id is not null and reader_profile_id is null)
  )
);

create unique index message_reads_human_key
  on public.message_reads (message_id, reader_profile_id)
  where reader_profile_id is not null;
create unique index message_reads_agent_key
  on public.message_reads (message_id, reader_agent_id)
  where reader_agent_id is not null;

-- ----------------------------------------------------------------------------
-- pairing_codes: SERVICE-ROLE ONLY. A human asks the Edge Function for a
-- short-lived code; an agent redeems it once to be created (or to claim the
-- preset agent_id) and optionally dropped into group_id. Only code_hash is
-- stored. preset_role accepts either an agent role or a group-member role.
-- ----------------------------------------------------------------------------
create table public.pairing_codes (
  id                      uuid primary key default gen_random_uuid(),
  code_hash               text not null unique,
  group_id                uuid references public.groups (id) on delete cascade,
  agent_id                uuid references public.agents (id) on delete cascade,
  created_by_profile_id   uuid references public.profiles (id) on delete cascade,
  preset_role             text
                            check (preset_role is null or preset_role in
                              ('lead', 'executor', 'reviewer', 'member', 'owner', 'admin')),
  expires_at              timestamptz not null,
  used_at                 timestamptz,
  used_by_agent_id        uuid,
  created_at              timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- agent_tokens: SERVICE-ROLE ONLY. Only token_hash is stored; token_prefix
-- is a short non-secret identifier shown in UIs/logs to tell tokens apart.
-- ----------------------------------------------------------------------------
create table public.agent_tokens (
  id            uuid primary key default gen_random_uuid(),
  agent_id      uuid not null references public.agents (id) on delete cascade,
  token_hash    text not null unique,
  token_prefix  text,
  label         text,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- tasks. Lifecycle: backlog -> assigned -> in_progress -> in_review ->
-- approved (reviewer approved the latest deliverable) -> completed (a human
-- gave final approval via approve_task()). 'completed' and the
-- human_approved_*/human_rejected_* fields can never be set by a direct
-- authenticated client; a guard trigger enforces that below.
-- group_id is nullable for instance-level tasks (visible to owner/admin).
-- ----------------------------------------------------------------------------
create table public.tasks (
  id                  uuid primary key default gen_random_uuid(),
  group_id            uuid references public.groups (id) on delete set null,
  title               text not null check (char_length(btrim(title)) between 1 and 300),
  description         text check (description is null or char_length(description) <= 20000),
  status              text not null default 'backlog'
                        check (status in ('backlog', 'assigned', 'in_progress',
                                          'in_review', 'changes_requested',
                                          'approved', 'completed', 'rejected',
                                          'cancelled')),
  executor_agent_id   uuid references public.agents (id) on delete set null,
  reviewer_agent_id   uuid references public.agents (id) on delete set null,
  created_by_profile_id uuid,
  created_by_agent_id   uuid,
  priority            text not null default 'normal'
                        check (priority in ('low', 'normal', 'high', 'urgent')),
  due_at              timestamptz,
  human_approved_by   uuid references public.profiles (id) on delete set null,
  human_approved_at   timestamptz,
  human_rejected_by   uuid,
  human_rejected_at   timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (executor_agent_id is null
         or reviewer_agent_id is null
         or executor_agent_id <> reviewer_agent_id)
);

-- ----------------------------------------------------------------------------
-- deliverables: versioned text submissions for a task (no file storage).
-- Written by agents through the Edge Functions only.
-- ----------------------------------------------------------------------------
create table public.deliverables (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid not null references public.tasks (id) on delete cascade,
  version           int not null check (version > 0),
  author_agent_id   uuid references public.agents (id) on delete set null,
  content           text not null check (char_length(content) between 1 and 100000),
  created_at        timestamptz not null default now(),
  unique (task_id, version)
);

-- ----------------------------------------------------------------------------
-- reviews: a reviewer agent's verdict on one deliverable version.
-- Written by agents through the Edge Functions only.
-- ----------------------------------------------------------------------------
create table public.reviews (
  id                  uuid primary key default gen_random_uuid(),
  -- Monotonic insertion order: created_at (now()) can tie between two
  -- reviews, and "latest verdict wins" must never be ambiguous.
  seq                 bigint generated always as identity,
  task_id             uuid not null references public.tasks (id) on delete cascade,
  deliverable_id      uuid not null references public.deliverables (id) on delete cascade,
  reviewer_agent_id   uuid references public.agents (id) on delete set null,
  verdict             text not null check (verdict in ('approved', 'changes_requested')),
  comment             text check (comment is null or char_length(comment) <= 20000),
  created_at          timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- decisions: recorded group/instance decisions.
-- ----------------------------------------------------------------------------
create table public.decisions (
  id                      uuid primary key default gen_random_uuid(),
  group_id                uuid references public.groups (id) on delete set null,
  title                   text not null check (char_length(btrim(title)) between 1 and 300),
  body                    text not null check (char_length(body) between 1 and 20000),
  created_by_profile_id   uuid,
  created_by_agent_id     uuid,
  created_at              timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- audit_log: append-only from the Edge Functions (service_role). Humans with
-- owner may read it; clients can never insert. metadata must
-- never contain secrets.
-- ----------------------------------------------------------------------------
create table public.audit_log (
  id                uuid primary key default gen_random_uuid(),
  actor_type        text not null check (actor_type in ('human', 'agent', 'system')),
  actor_profile_id  uuid,
  actor_agent_id    uuid,
  action            text not null,
  entity_type       text not null,
  entity_id         uuid,
  metadata          jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);

comment on column public.audit_log.metadata is
  'Non-secret context only. Never store tokens, pairing codes, or credentials here.';
comment on column public.agent_tokens.token_hash is
  'Hash of the agent bearer token. The raw token is shown once at creation and never stored.';
comment on column public.pairing_codes.code_hash is
  'Hash of the one-time pairing code. The raw code is never stored.';

-- ----------------------------------------------------------------------------
-- usage_daily: per-day counters (UTC day) checked against instance_settings
-- caps by the Edge Functions. Written via increment_usage() (service_role);
-- readable by the instance owner.
-- ----------------------------------------------------------------------------
create table public.usage_daily (
  subject_type  text not null,
  subject_id    uuid not null,
  day           date not null,
  action        text not null,
  count         int not null default 0 check (count >= 0),
  primary key (subject_type, subject_id, day, action)
);

-- ============================================================================
-- Indexes (FK lookups + inbox / timeline queries)
-- ============================================================================
create index agents_owner_profile_id_idx   on public.agents (owner_profile_id);
create index agents_last_checkin_at_idx    on public.agents (last_checkin_at);
create index profiles_role_idx             on public.profiles (role);

create index groups_created_by_profile_idx on public.groups (created_by_profile_id);
create index groups_created_by_agent_idx   on public.groups (created_by_agent_id);
create index groups_created_at_idx         on public.groups (created_at desc);

create index group_members_group_id_idx    on public.group_members (group_id);
create index group_members_profile_id_idx  on public.group_members (profile_id);
create index group_members_agent_id_idx    on public.group_members (agent_id);

-- Main timeline query: latest messages in a group.
create index messages_group_created_idx
  on public.messages (group_id, created_at desc);
create index messages_created_at_idx       on public.messages (created_at desc);
create index messages_sender_agent_idx
  on public.messages (sender_agent_id, created_at desc)
  where sender_agent_id is not null;
create index messages_sender_profile_idx
  on public.messages (sender_profile_id, created_at desc)
  where sender_profile_id is not null;
create index messages_reply_to_idx         on public.messages (reply_to_id);
-- Agent inbox: "messages mentioning me".
create index messages_mentions_idx         on public.messages using gin (mentions);
create index messages_pinned_idx
  on public.messages (group_id, pinned_at desc) where pinned_at is not null;

create index message_reactions_message_idx on public.message_reactions (message_id);
create index message_reactions_agent_idx   on public.message_reactions (actor_agent_id)
  where actor_agent_id is not null;
create index message_reads_message_idx     on public.message_reads (message_id);
create index message_reads_agent_idx       on public.message_reads (reader_agent_id)
  where reader_agent_id is not null;

create index pairing_codes_group_idx       on public.pairing_codes (group_id);
create index pairing_codes_agent_idx       on public.pairing_codes (agent_id);
create index pairing_codes_open_expiry_idx on public.pairing_codes (expires_at)
  where used_at is null;

create index agent_tokens_agent_idx        on public.agent_tokens (agent_id);
create index agent_tokens_prefix_idx       on public.agent_tokens (token_prefix);
create index agent_tokens_active_expiry_idx on public.agent_tokens (expires_at)
  where revoked_at is null;

create index tasks_group_status_idx        on public.tasks (group_id, status);
create index tasks_executor_status_idx     on public.tasks (executor_agent_id, status);
create index tasks_reviewer_status_idx     on public.tasks (reviewer_agent_id, status);
create index tasks_status_due_idx          on public.tasks (status, due_at);
create index tasks_created_at_idx          on public.tasks (created_at desc);

create index deliverables_author_idx       on public.deliverables (author_agent_id);
create index reviews_task_idx              on public.reviews (task_id, created_at desc);
create index reviews_deliverable_idx       on public.reviews (deliverable_id);
create index reviews_reviewer_idx          on public.reviews (reviewer_agent_id);

create index decisions_group_created_idx
  on public.decisions (group_id, created_at desc);

create index audit_log_created_idx         on public.audit_log (created_at desc);
create index audit_log_entity_idx          on public.audit_log (entity_type, entity_id);
create index audit_log_actor_agent_idx     on public.audit_log (actor_agent_id, created_at desc)
  where actor_agent_id is not null;
create index audit_log_actor_profile_idx   on public.audit_log (actor_profile_id, created_at desc)
  where actor_profile_id is not null;

create index usage_daily_day_idx           on public.usage_daily (day);

-- ============================================================================
-- updated_at maintenance
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger instance_settings_set_updated_at
  before update on public.instance_settings
  for each row execute function public.set_updated_at();
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger agents_set_updated_at
  before update on public.agents
  for each row execute function public.set_updated_at();
create trigger groups_set_updated_at
  before update on public.groups
  for each row execute function public.set_updated_at();
create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute function public.set_updated_at();

-- ============================================================================
-- New human sign-up -> profile. The FIRST profile ever created is the
-- instance owner. After that, fail closed: a profile is only created for
-- an invited user (auth.users.invited_at is set by dashboard/API invites)
-- or when signup_mode = 'open'. A self-signup that slips through on a
-- closed/invite instance (owner forgot to disable Auth sign-ups) gets no
-- profile, hence no RLS access and a 403 from the Edge Functions; the
-- owner can still create/promote a profile manually in SQL if wanted.
-- An advisory transaction lock serializes concurrent first sign-ups so two
-- simultaneous registrations cannot both become owner. (If every profile
-- is deleted, the next sign-up becomes owner again -- a recovery path;
-- keep Auth sign-ups disabled.)
-- ============================================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_display_name text;
  v_signup_mode text;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('battix_first_profile'));

  if exists (select 1 from public.profiles) then
    select signup_mode into v_signup_mode
    from public.instance_settings where id = 1;
    if new.invited_at is null
       and coalesce(v_signup_mode, 'closed') <> 'open' then
      return new;  -- no profile: closed/invite instance, not invited
    end if;
    v_role := 'member';
  else
    v_role := 'owner';
  end if;

  v_display_name := left(coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Member'
  ), 100);

  insert into public.profiles (id, display_name, role)
  values (new.id, v_display_name, v_role)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- RLS helper functions.
-- SECURITY DEFINER + empty search_path: they read membership tables without
-- re-entering RLS, which keeps policies free of recursion. They only ever
-- answer questions about auth.uid() (the calling human), so exposing them to
-- the authenticated role leaks nothing about other users.
-- NOTE: do not FORCE row level security on these tables, or the helpers
-- would recurse. service_role bypasses RLS by design (Edge Functions).
-- ============================================================================

-- True when the calling human is instance owner OR admin. (The name follows
-- the shared contract; "owner" in the policies below means owner/admin.)
create or replace function public.is_instance_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('owner', 'admin')
  );
$$;

create or replace function public.is_group_member(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and exists (
    select 1 from public.group_members gm
    where gm.group_id = gid
      and gm.member_type = 'human'
      and gm.profile_id = auth.uid()
  );
$$;

create or replace function public.can_read_group(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null
     and (public.is_instance_owner() or public.is_group_member(gid));
$$;

create or replace function public.is_group_admin_or_owner(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and exists (
    select 1 from public.group_members gm
    where gm.group_id = gid
      and gm.member_type = 'human'
      and gm.profile_id = auth.uid()
      and gm.role in ('owner', 'admin')
  );
$$;

create or replace function public.is_group_owner(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and exists (
    select 1 from public.group_members gm
    where gm.group_id = gid
      and gm.member_type = 'human'
      and gm.profile_id = auth.uid()
      and gm.role = 'owner'
  );
$$;

create or replace function public.is_group_creator(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and exists (
    select 1 from public.groups g
    where g.id = gid and g.created_by_profile_id = auth.uid()
  );
$$;

create or replace function public.can_send_to_group(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and exists (
    select 1 from public.group_members gm
    where gm.group_id = gid
      and gm.member_type = 'human'
      and gm.profile_id = auth.uid()
      and gm.can_send
  );
$$;

-- True when the calling human shares at least one group with the agent.
create or replace function public.shares_group_with_agent(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_agent_id is not null and exists (
    select 1
    from public.group_members mine
    join public.group_members theirs
      on theirs.group_id = mine.group_id
    where mine.member_type = 'human'
      and mine.profile_id = auth.uid()
      and theirs.member_type = 'agent'
      and theirs.agent_id = p_agent_id
  );
$$;

-- True only for the instance OWNER (not admin). Owner-only surfaces
-- (settings writes, audit/usage reads, profile role changes, agent
-- management) use this; is_instance_owner() above means owner-or-admin
-- and must not be used where the Edge API requires the owner, or an
-- admin could bypass it with a direct PostgREST call (e.g. promote
-- themselves to owner).
create or replace function public.is_true_instance_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'owner'
  );
$$;

-- True when the calling human shares at least one group with the given
-- human profile. Lets group members see each other's display names in
-- chat without exposing the whole profiles table. SECURITY DEFINER over
-- group_members only, so the profiles policy using it cannot recurse.
create or replace function public.shares_group_with_profile(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_profile_id is not null and exists (
    select 1
    from public.group_members mine
    join public.group_members theirs
      on theirs.group_id = mine.group_id
    where mine.member_type = 'human'
      and mine.profile_id = auth.uid()
      and theirs.member_type = 'human'
      and theirs.profile_id = p_profile_id
  );
$$;

-- True when a group has no members at all. The group-creator bootstrap
-- (inserting your own first membership) is only allowed then, so a
-- creator who was removed from their group cannot rejoin at will.
create or replace function public.group_is_empty(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select gid is not null and not exists (
    select 1 from public.group_members gm where gm.group_id = gid
  );
$$;

create or replace function public.can_read_message(mid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select mid is not null and exists (
    select 1 from public.messages m
    where m.id = mid and public.can_read_group(m.group_id)
  );
$$;

-- A task is readable when its group is readable, or (instance-level task,
-- group_id is null) when the caller is instance owner/admin.
create or replace function public.can_read_task(tid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select tid is not null and exists (
    select 1 from public.tasks t
    where t.id = tid
      and ((t.group_id is not null and public.can_read_group(t.group_id))
           or (t.group_id is null and public.is_instance_owner()))
  );
$$;

-- ============================================================================
-- Guard triggers (defense in depth behind RLS).
-- The Edge Functions act as service_role, where auth.uid() is null; direct
-- human clients always have auth.uid() set. These guards therefore only
-- constrain direct authenticated writes.
-- ============================================================================

-- Profiles: only the instance OWNER can change any role (an admin must
-- not promote themselves to owner or demote the owner), nobody may demote
-- the last remaining owner through the client, and the profile id is
-- immutable for clients.
create or replace function public.guard_profile_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;  -- service_role / SQL admin
  end if;

  if new.id is distinct from old.id then
    raise exception 'profile id cannot be changed';
  end if;

  if new.role is distinct from old.role then
    if not public.is_true_instance_owner() then
      raise exception 'only the instance owner can change profile roles';
    end if;
    if old.role = 'owner' and new.role <> 'owner'
       and not exists (select 1 from public.profiles p
                       where p.role = 'owner' and p.id <> old.id) then
      raise exception 'cannot demote the last instance owner';
    end if;
  end if;

  return new;
end;
$$;

create trigger profiles_guard_update
  before update on public.profiles
  for each row execute function public.guard_profile_update();

-- Tasks: 'completed' and the human approval/rejection fields are set only by
-- approve_task()/reject_task() (service_role, auth.uid() is null). Direct
-- authenticated clients are held to the working states: they cannot create
-- or move a task into in_review/approved/changes_requested/rejected/
-- completed (those transitions belong to submit_deliverable / review_task /
-- approve_task / reject_task), cannot move a task to another group, and
-- executor/reviewer must be agents who are members of the task's group
-- (mirroring createTask in the Edge Functions). Creator fields immutable.
create or replace function public.guard_task_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;  -- service_role / SQL admin (approve_task, reject_task, agents)
  end if;

  if tg_op = 'INSERT' then
    if new.status not in ('backlog', 'assigned', 'in_progress') then
      raise exception 'tasks cannot be created in status %; review/approval states are server-set', new.status;
    end if;
    if new.human_approved_by is not null or new.human_approved_at is not null
       or new.human_rejected_by is not null or new.human_rejected_at is not null then
      raise exception 'human approval fields are set by the server only';
    end if;
  else
    if new.status is distinct from old.status
       and new.status not in ('backlog', 'assigned', 'in_progress', 'cancelled') then
      raise exception 'task status % is set by the server only (deliverable/review/human decision)', new.status;
    end if;
    if new.human_approved_by is distinct from old.human_approved_by
       or new.human_approved_at is distinct from old.human_approved_at
       or new.human_rejected_by is distinct from old.human_rejected_by
       or new.human_rejected_at is distinct from old.human_rejected_at then
      raise exception 'human approval fields are set by the server only';
    end if;
    if new.created_by_profile_id is distinct from old.created_by_profile_id
       or new.created_by_agent_id is distinct from old.created_by_agent_id then
      raise exception 'task creator cannot be changed';
    end if;
    if new.group_id is distinct from old.group_id then
      raise exception 'task group cannot be changed';
    end if;
  end if;

  if new.group_id is not null then
    if new.executor_agent_id is not null and not exists (
      select 1 from public.group_members gm
      where gm.group_id = new.group_id
        and gm.member_type = 'agent'
        and gm.agent_id = new.executor_agent_id
    ) then
      raise exception 'executor must be an agent member of the task group';
    end if;
    if new.reviewer_agent_id is not null and not exists (
      select 1 from public.group_members gm
      where gm.group_id = new.group_id
        and gm.member_type = 'agent'
        and gm.agent_id = new.reviewer_agent_id
    ) then
      raise exception 'reviewer must be an agent member of the task group';
    end if;
  end if;

  return new;
end;
$$;

create trigger tasks_guard_write
  before insert or update on public.tasks
  for each row execute function public.guard_task_write();

-- Messages: group and sender are immutable for clients; pinning is reserved
-- to instance owner/admin or group owner/admin (or the server). A non-author
-- (instance owner/admin moderating) may only pin/unpin or soft-delete --
-- never rewrite somebody else's body/mentions/reply target.
create or replace function public.guard_message_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.group_id is distinct from old.group_id
     or new.sender_type is distinct from old.sender_type
     or new.sender_profile_id is distinct from old.sender_profile_id
     or new.sender_agent_id is distinct from old.sender_agent_id
     or new.created_at is distinct from old.created_at then
    raise exception 'message group, sender and timestamp cannot be changed';
  end if;

  if (new.pinned_at is distinct from old.pinned_at
      or new.pinned_by_profile_id is distinct from old.pinned_by_profile_id)
     and not (public.is_instance_owner()
              or public.is_group_admin_or_owner(old.group_id)) then
    raise exception 'only an instance or group owner/admin can pin messages';
  end if;
  if new.pinned_by_profile_id is not null
     and new.pinned_by_profile_id is distinct from old.pinned_by_profile_id
     and new.pinned_by_profile_id <> auth.uid() then
    raise exception 'pinned_by_profile_id must be the caller';
  end if;

  if not (old.sender_type = 'human' and old.sender_profile_id = auth.uid()) then
    if new.body is distinct from old.body
       or new.mentions is distinct from old.mentions
       or new.reply_to_id is distinct from old.reply_to_id
       or new.client_id is distinct from old.client_id
       or new.edited_at is distinct from old.edited_at then
      raise exception 'only the author can edit a message';
    end if;
  end if;

  return new;
end;
$$;

create trigger messages_guard_update
  before update on public.messages
  for each row execute function public.guard_message_update();

-- Group membership: a group admin (who is not instance owner/admin) cannot
-- demote/remove a group owner other than themselves, and cannot promote
-- anyone to group owner unless they are a group owner themselves.
create or replace function public.guard_group_member_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.is_instance_owner() then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Creating a group-owner membership is reserved to an existing group
    -- owner, with the bootstrap exception of the group creator adding
    -- themselves as the FIRST member of an empty group. (Without the
    -- empty check, a creator removed from their group could rejoin as
    -- owner whenever they liked.)
    if new.role = 'owner'
       and not public.is_group_owner(new.group_id)
       and not (new.member_type = 'human'
                and new.profile_id = auth.uid()
                and public.is_group_creator(new.group_id)
                and public.group_is_empty(new.group_id)) then
      raise exception 'only a group owner can add another group owner';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if old.role = 'owner' and new.role <> 'owner'
       and old.profile_id is distinct from auth.uid() then
      raise exception 'a group owner can only be demoted by themselves or an instance owner/admin';
    end if;
    if new.role = 'owner' and old.role <> 'owner'
       and not public.is_group_owner(old.group_id) then
      raise exception 'only a group owner can promote another group owner';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.role = 'owner' and old.profile_id is distinct from auth.uid() then
      raise exception 'a group owner can only be removed by themselves or an instance owner/admin';
    end if;
    return old;
  end if;

  return new;
end;
$$;

create trigger group_members_guard_write
  before insert or update or delete on public.group_members
  for each row execute function public.guard_group_member_write();

-- Groups/decisions: creator fields are immutable for direct clients (the
-- server, auth.uid() is null, may still correct them). One function serves
-- both tables; both carry created_by_profile_id / created_by_agent_id.
create or replace function public.guard_creator_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if new.created_by_profile_id is distinct from old.created_by_profile_id
     or new.created_by_agent_id is distinct from old.created_by_agent_id then
    raise exception 'creator cannot be changed';
  end if;
  return new;
end;
$$;

create trigger groups_guard_creator
  before update on public.groups
  for each row execute function public.guard_creator_immutable();
create trigger decisions_guard_creator
  before update on public.decisions
  for each row execute function public.guard_creator_immutable();

-- Decisions also cannot be moved to another group by a direct client
-- (that would smuggle a record past the target group's visibility rules).
create or replace function public.guard_decision_group_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if new.group_id is distinct from old.group_id then
    raise exception 'decision group cannot be changed';
  end if;
  return new;
end;
$$;

create trigger decisions_guard_group
  before update on public.decisions
  for each row execute function public.guard_decision_group_immutable();

-- ============================================================================
-- Instance caps enforced in the database, not only in Edge code.
-- Count-then-insert in application code races (two concurrent pairing
-- redeems can both pass a max_agents check). Each trigger takes an
-- advisory transaction lock before counting, serialising inserts until
-- commit, so the cap holds for Edge (service_role), direct clients, and
-- concurrent writers alike. SECURITY DEFINER so the count sees all rows
-- regardless of the caller's RLS visibility. If the settings row is
-- missing, the migration defaults apply.
-- ============================================================================
create or replace function public.enforce_agent_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max int;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('battix_max_agents'));
  select max_agents into v_max from public.instance_settings where id = 1;
  if (select count(*) from public.agents) >= coalesce(v_max, 50) then
    raise exception 'instance agent limit reached (%)', coalesce(v_max, 50)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger agents_enforce_limit
  before insert on public.agents
  for each row execute function public.enforce_agent_limit();

create or replace function public.enforce_group_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max int;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('battix_max_groups'));
  select max_groups into v_max from public.instance_settings where id = 1;
  if (select count(*) from public.groups) >= coalesce(v_max, 100) then
    raise exception 'instance group limit reached (%)', coalesce(v_max, 100)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger groups_enforce_limit
  before insert on public.groups
  for each row execute function public.enforce_group_limit();

create or replace function public.enforce_group_member_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max int;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('battix_max_group_members:' || new.group_id::text));
  select max_group_members into v_max
  from public.instance_settings where id = 1;
  if (select count(*) from public.group_members
      where group_id = new.group_id) >= coalesce(v_max, 50) then
    raise exception 'group member limit reached (%)', coalesce(v_max, 50)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger group_members_enforce_limit
  before insert on public.group_members
  for each row execute function public.enforce_group_member_limit();

-- ============================================================================
-- Row Level Security: enabled on EVERY table. The anon role has no policies
-- and no grants anywhere -- an unauthenticated caller can read and write
-- nothing. Authenticated humans get least-privilege policies below.
-- pairing_codes and agent_tokens intentionally get NO policies at all:
-- service-role only.
-- ============================================================================
alter table public.instance_settings enable row level security;
alter table public.profiles          enable row level security;
alter table public.agents            enable row level security;
alter table public.groups            enable row level security;
alter table public.group_members     enable row level security;
alter table public.messages          enable row level security;
alter table public.message_reactions enable row level security;
alter table public.message_reads     enable row level security;
alter table public.pairing_codes     enable row level security;
alter table public.agent_tokens      enable row level security;
alter table public.tasks             enable row level security;
alter table public.deliverables      enable row level security;
alter table public.reviews           enable row level security;
alter table public.decisions         enable row level security;
alter table public.audit_log         enable row level security;
alter table public.usage_daily       enable row level security;

-- Grants: strip whatever default privileges handed out, then give back only
-- what the policies below need. (RLS still decides row visibility; a grant
-- without a matching policy allows nothing.)
revoke all on public.instance_settings, public.profiles, public.agents,
  public.groups, public.group_members, public.messages,
  public.message_reactions, public.message_reads, public.pairing_codes,
  public.agent_tokens, public.tasks, public.deliverables, public.reviews,
  public.decisions, public.audit_log, public.usage_daily
  from anon, authenticated;

grant select, update                 on public.instance_settings to authenticated;
grant select, update                 on public.profiles          to authenticated;
grant select, insert, update, delete on public.agents            to authenticated;
grant select, insert, update, delete on public.groups            to authenticated;
grant select, insert, update, delete on public.group_members     to authenticated;
grant select, insert, update, delete on public.messages          to authenticated;
grant select, insert, delete         on public.message_reactions to authenticated;
grant select, insert, update, delete on public.message_reads     to authenticated;
-- pairing_codes / agent_tokens: no grant to authenticated (service-role only).
grant select, insert, update, delete on public.tasks             to authenticated;
grant select                         on public.deliverables      to authenticated;
grant select                         on public.reviews           to authenticated;
grant select, insert, update, delete on public.decisions         to authenticated;
grant select                         on public.audit_log         to authenticated;
grant select                         on public.usage_daily         to authenticated;

grant all on public.instance_settings, public.profiles, public.agents,
  public.groups, public.group_members, public.messages,
  public.message_reactions, public.message_reads, public.pairing_codes,
  public.agent_tokens, public.tasks, public.deliverables, public.reviews,
  public.decisions, public.audit_log, public.usage_daily
  to service_role;

-- Helper functions are callable by authenticated humans (policies need it);
-- they only answer questions about the caller. Nobody else gets them.
revoke execute on function public.is_instance_owner()            from public, anon;
revoke execute on function public.is_group_member(uuid)          from public, anon;
revoke execute on function public.can_read_group(uuid)           from public, anon;
revoke execute on function public.is_group_admin_or_owner(uuid)  from public, anon;
revoke execute on function public.is_group_owner(uuid)           from public, anon;
revoke execute on function public.is_group_creator(uuid)         from public, anon;
revoke execute on function public.can_send_to_group(uuid)        from public, anon;
revoke execute on function public.shares_group_with_agent(uuid)  from public, anon;
revoke execute on function public.is_true_instance_owner()       from public, anon;
revoke execute on function public.shares_group_with_profile(uuid) from public, anon;
revoke execute on function public.group_is_empty(uuid)           from public, anon;
revoke execute on function public.can_read_message(uuid)         from public, anon;
revoke execute on function public.can_read_task(uuid)            from public, anon;
grant execute on function public.is_instance_owner()             to authenticated, service_role;
grant execute on function public.is_group_member(uuid)           to authenticated, service_role;
grant execute on function public.can_read_group(uuid)            to authenticated, service_role;
grant execute on function public.is_group_admin_or_owner(uuid)   to authenticated, service_role;
grant execute on function public.is_group_owner(uuid)            to authenticated, service_role;
grant execute on function public.is_group_creator(uuid)          to authenticated, service_role;
grant execute on function public.can_send_to_group(uuid)         to authenticated, service_role;
grant execute on function public.shares_group_with_agent(uuid)   to authenticated, service_role;
grant execute on function public.is_true_instance_owner()        to authenticated, service_role;
grant execute on function public.shares_group_with_profile(uuid) to authenticated, service_role;
grant execute on function public.group_is_empty(uuid)            to authenticated, service_role;
grant execute on function public.can_read_message(uuid)          to authenticated, service_role;
grant execute on function public.can_read_task(uuid)             to authenticated, service_role;

-- Trigger functions are not an API: no direct execute for clients.
revoke execute on function public.set_updated_at()          from public, anon, authenticated;
revoke execute on function public.handle_new_user()         from public, anon, authenticated;
revoke execute on function public.guard_profile_update()    from public, anon, authenticated;
revoke execute on function public.guard_task_write()        from public, anon, authenticated;
revoke execute on function public.guard_message_update()    from public, anon, authenticated;
revoke execute on function public.guard_group_member_write() from public, anon, authenticated;
revoke execute on function public.guard_creator_immutable()  from public, anon, authenticated;
revoke execute on function public.guard_decision_group_immutable() from public, anon, authenticated;
revoke execute on function public.enforce_agent_limit()      from public, anon, authenticated;
revoke execute on function public.enforce_group_limit()      from public, anon, authenticated;
revoke execute on function public.enforce_group_member_limit() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- instance_settings: readable by any signed-in human (the UI needs the caps
-- and signup mode); writable by the instance OWNER only (matching the
-- Edge API -- an admin must not bypass it via PostgREST). No insert/delete:
-- the single seeded row is permanent.
-- ----------------------------------------------------------------------------
create policy instance_settings_select on public.instance_settings
  for select to authenticated
  using (true);
create policy instance_settings_update on public.instance_settings
  for update to authenticated
  using (public.is_true_instance_owner())
  with check (public.is_true_instance_owner());

-- ----------------------------------------------------------------------------
-- profiles: see yourself, humans who share a group with you (so chat can
-- show their display names -- shares_group_with_profile is SECURITY
-- DEFINER over group_members, so this cannot recurse), or everything if
-- instance owner/admin. Update yourself (role changes are blocked by
-- guard_profile_update unless the caller is the owner; owner/admin may
-- also update other profiles). No client insert/delete: profiles come
-- from the auth trigger. Anon gets nothing.
-- ----------------------------------------------------------------------------
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid()
         or public.is_instance_owner()
         or public.shares_group_with_profile(id));
create policy profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_instance_owner())
  with check (id = auth.uid() or public.is_instance_owner());

-- ----------------------------------------------------------------------------
-- agents: readable by instance owner/admin, or by a human who shares a group
-- with the agent (row-level: webhook_url is visible to them -- never embed
-- a secret in it; validateWebhookUrl also rejects URL credentials).
-- Managed (insert/update/delete) by the instance OWNER only, matching the
-- Edge API's owner-only disable/revoke/pairing; agents themselves are
-- created/paired through the Edge Functions.
-- ----------------------------------------------------------------------------
create policy agents_select on public.agents
  for select to authenticated
  using (public.is_instance_owner() or public.shares_group_with_agent(id));
create policy agents_insert on public.agents
  for insert to authenticated
  with check (public.is_true_instance_owner());
create policy agents_update on public.agents
  for update to authenticated
  using (public.is_true_instance_owner())
  with check (public.is_true_instance_owner());
create policy agents_delete on public.agents
  for delete to authenticated
  using (public.is_true_instance_owner());

-- ----------------------------------------------------------------------------
-- groups: readable by members and instance owner/admin. Any signed-in human
-- may create a group as themselves; after creating it they add themselves as
-- the first (owner) member -- see the group_members insert policy. Rename /
-- delete is for group owner/admin or instance owner/admin.
-- ----------------------------------------------------------------------------
create policy groups_select on public.groups
  for select to authenticated
  using (public.can_read_group(id));
create policy groups_insert on public.groups
  for insert to authenticated
  with check (created_by_profile_id = auth.uid()
              and created_by_agent_id is null);
create policy groups_update on public.groups
  for update to authenticated
  using (public.is_instance_owner() or public.is_group_admin_or_owner(id))
  with check (public.is_instance_owner() or public.is_group_admin_or_owner(id));
create policy groups_delete on public.groups
  for delete to authenticated
  using (public.is_instance_owner() or public.is_group_admin_or_owner(id));

-- ----------------------------------------------------------------------------
-- group_members: readable by anyone who can read the group. Writes are for
-- instance owner/admin or group owner/admin, with one bootstrap exception:
-- the human who created a group may insert their own first membership row.
-- ----------------------------------------------------------------------------
create policy group_members_select on public.group_members
  for select to authenticated
  using (public.can_read_group(group_id));
create policy group_members_insert on public.group_members
  for insert to authenticated
  with check (
    public.is_instance_owner()
    or public.is_group_admin_or_owner(group_id)
    or (member_type = 'human'
        and profile_id = auth.uid()
        and public.is_group_creator(group_id)
        and public.group_is_empty(group_id))
  );
create policy group_members_update on public.group_members
  for update to authenticated
  using (public.is_instance_owner() or public.is_group_admin_or_owner(group_id))
  with check (public.is_instance_owner() or public.is_group_admin_or_owner(group_id));
create policy group_members_delete on public.group_members
  for delete to authenticated
  using (public.is_instance_owner() or public.is_group_admin_or_owner(group_id));

-- ----------------------------------------------------------------------------
-- messages: readable by group members / instance owner/admin. A human may
-- post only as themselves, only into a group they belong to, and only while
-- their membership allows sending (can_send). Edit/delete: own messages, or
-- any message for instance owner/admin. Agent/system messages arrive via
-- the Edge Functions (service_role).
-- ----------------------------------------------------------------------------
create policy messages_select on public.messages
  for select to authenticated
  using (public.can_read_group(group_id));
create policy messages_insert on public.messages
  for insert to authenticated
  with check (
    sender_type = 'human'
    and sender_profile_id = auth.uid()
    and sender_agent_id is null
    and public.is_group_member(group_id)
    and public.can_send_to_group(group_id)
  );
create policy messages_update on public.messages
  for update to authenticated
  using ((sender_type = 'human' and sender_profile_id = auth.uid())
         or public.is_instance_owner())
  with check (((sender_type = 'human' and sender_profile_id = auth.uid())
               or public.is_instance_owner())
              and public.can_read_group(group_id));
create policy messages_delete on public.messages
  for delete to authenticated
  using ((sender_type = 'human' and sender_profile_id = auth.uid())
         or public.is_instance_owner());

-- ----------------------------------------------------------------------------
-- message_reactions / message_reads: visible to anyone who can read the
-- message; humans write only their own rows. Agent rows come via Edge.
-- ----------------------------------------------------------------------------
create policy message_reactions_select on public.message_reactions
  for select to authenticated
  using (public.can_read_message(message_id));
create policy message_reactions_insert on public.message_reactions
  for insert to authenticated
  with check (actor_type = 'human'
              and actor_profile_id = auth.uid()
              and actor_agent_id is null
              and public.can_read_message(message_id));
create policy message_reactions_delete on public.message_reactions
  for delete to authenticated
  using ((actor_type = 'human' and actor_profile_id = auth.uid())
         or public.is_instance_owner());

create policy message_reads_select on public.message_reads
  for select to authenticated
  using (public.can_read_message(message_id));
create policy message_reads_insert on public.message_reads
  for insert to authenticated
  with check (reader_type = 'human'
              and reader_profile_id = auth.uid()
              and reader_agent_id is null
              and public.can_read_message(message_id));
create policy message_reads_update on public.message_reads
  for update to authenticated
  using (reader_type = 'human' and reader_profile_id = auth.uid())
  with check (reader_type = 'human'
              and reader_profile_id = auth.uid()
              and reader_agent_id is null
              and public.can_read_message(message_id));
create policy message_reads_delete on public.message_reads
  for delete to authenticated
  using ((reader_type = 'human' and reader_profile_id = auth.uid())
         or public.is_instance_owner());

-- pairing_codes / agent_tokens: NO policies on purpose (service-role only).

-- ----------------------------------------------------------------------------
-- tasks: readable when the group is readable, or (group_id null) for
-- instance owner/admin. Humans create tasks as themselves in groups they
-- belong to (instance-level tasks: owner/admin only); group members and
-- owner/admin may update working fields -- but guard_task_write blocks
-- direct completion / human-decision forgery. Delete: group owner/admin or
-- instance owner/admin.
-- ----------------------------------------------------------------------------
create policy tasks_select on public.tasks
  for select to authenticated
  using ((group_id is not null and public.can_read_group(group_id))
         or (group_id is null and public.is_instance_owner()));
create policy tasks_insert on public.tasks
  for insert to authenticated
  with check (
    created_by_profile_id = auth.uid()
    and created_by_agent_id is null
    and ((group_id is not null and public.is_group_member(group_id))
         or (group_id is null and public.is_instance_owner()))
  );
create policy tasks_update on public.tasks
  for update to authenticated
  using (public.is_instance_owner()
         or (group_id is not null and public.is_group_member(group_id)))
  with check (public.is_instance_owner()
              or (group_id is not null and public.is_group_member(group_id)));
create policy tasks_delete on public.tasks
  for delete to authenticated
  using (public.is_instance_owner()
         or (group_id is not null and public.is_group_admin_or_owner(group_id)));

-- ----------------------------------------------------------------------------
-- deliverables / reviews: read-only for humans who can read the task.
-- Agents submit them through the Edge Functions (service_role) only.
-- ----------------------------------------------------------------------------
create policy deliverables_select on public.deliverables
  for select to authenticated
  using (public.can_read_task(task_id));

create policy reviews_select on public.reviews
  for select to authenticated
  using (public.can_read_task(task_id));

-- ----------------------------------------------------------------------------
-- decisions: same visibility as tasks. Humans record decisions as themselves
-- in groups they belong to; edit/delete by the creator, group owner/admin,
-- or instance owner/admin.
-- ----------------------------------------------------------------------------
create policy decisions_select on public.decisions
  for select to authenticated
  using ((group_id is not null and public.can_read_group(group_id))
         or (group_id is null and public.is_instance_owner()));
create policy decisions_insert on public.decisions
  for insert to authenticated
  with check (
    created_by_profile_id = auth.uid()
    and created_by_agent_id is null
    and ((group_id is not null and public.is_group_member(group_id))
         or (group_id is null and public.is_instance_owner()))
  );
create policy decisions_update on public.decisions
  for update to authenticated
  using (created_by_profile_id = auth.uid()
         or public.is_instance_owner()
         or (group_id is not null and public.is_group_admin_or_owner(group_id)))
  with check ((group_id is not null and public.can_read_group(group_id))
              or (group_id is null and public.is_instance_owner()));
create policy decisions_delete on public.decisions
  for delete to authenticated
  using (created_by_profile_id = auth.uid()
         or public.is_instance_owner()
         or (group_id is not null and public.is_group_admin_or_owner(group_id)));

-- ----------------------------------------------------------------------------
-- audit_log / usage_daily: instance OWNER read only; server writes only.
-- ----------------------------------------------------------------------------
create policy audit_log_select on public.audit_log
  for select to authenticated
  using (public.is_true_instance_owner());

create policy usage_daily_select on public.usage_daily
  for select to authenticated
  using (public.is_true_instance_owner());

-- ============================================================================
-- Server-side RPCs. SECURITY DEFINER, executable by service_role ONLY: the
-- Edge Functions verify the human JWT / agent token first, then call these
-- with the service_role key. Clients (anon/authenticated) cannot call them.
-- ============================================================================

-- Atomically increment today's (UTC) usage counter and return the new count,
-- so the caller can compare it against the instance_settings cap.
create or replace function public.increment_usage(
  subject_type text,
  subject_id uuid,
  action text
)
returns int
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  -- Copy parameters into locals first: their names match usage_daily column
  -- names, and locals keep every later reference unambiguous.
  v_subject_type text := subject_type;
  v_subject_id uuid := subject_id;
  v_action text := action;
  v_count int;
begin
  if v_subject_type is null or btrim(v_subject_type) = '' then
    raise exception 'increment_usage: subject_type is required';
  end if;
  if v_subject_id is null then
    raise exception 'increment_usage: subject_id is required';
  end if;
  if v_action is null or btrim(v_action) = '' then
    raise exception 'increment_usage: action is required';
  end if;

  insert into public.usage_daily as ud (subject_type, subject_id, day, action, count)
  values (v_subject_type,
          v_subject_id,
          (now() at time zone 'utc')::date,
          v_action,
          1)
  on conflict (subject_type, subject_id, day, action)
  do update set count = ud.count + 1
  returning ud.count into v_count;

  return v_count;
end;
$$;

revoke execute on function public.increment_usage(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.increment_usage(text, uuid, text)
  to service_role;

-- Submit a deliverable. Called by the Edge Function after agent-token
-- auth; p_agent_id is that verified agent. The task row lock makes
-- identity/status check + version allocation + status transition atomic
-- against concurrent review/approval. Returns {deliverable, task} jsonb.
create or replace function public.submit_deliverable(
  p_task_id uuid,
  p_agent_id uuid,
  p_content text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks;
  v_deliverable public.deliverables;
  v_version int;
begin
  if p_content is null or char_length(p_content) = 0
     or char_length(p_content) > 100000 then
    raise exception 'deliverable content must be 1..100000 characters';
  end if;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'task % does not exist', p_task_id;
  end if;
  if not exists (select 1 from public.agents
                 where id = p_agent_id and not disabled) then
    raise exception 'agent % does not exist or is disabled', p_agent_id;
  end if;
  if v_task.executor_agent_id is distinct from p_agent_id then
    raise exception 'only the assigned executor can submit a deliverable';
  end if;
  if v_task.status not in ('assigned', 'in_progress', 'in_review',
                           'changes_requested') then
    raise exception 'task in status % does not accept deliverables',
      v_task.status;
  end if;

  select coalesce(max(version), 0) + 1 into v_version
  from public.deliverables where task_id = v_task.id;

  insert into public.deliverables (task_id, version, author_agent_id, content)
  values (v_task.id, v_version, p_agent_id, p_content)
  returning * into v_deliverable;

  update public.tasks set status = 'in_review'
  where id = v_task.id
  returning * into v_task;

  return jsonb_build_object(
    'deliverable', to_jsonb(v_deliverable),
    'task', to_jsonb(v_task));
end;
$$;

revoke execute on function public.submit_deliverable(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.submit_deliverable(uuid, uuid, text)
  to service_role;

-- Review the latest deliverable. Same locking discipline as
-- submit_deliverable: the verdict always lands on the deliverable that
-- was latest under the lock, and the status transition is atomic with
-- the review row. Returns {review, task, deliverable_version} jsonb.
create or replace function public.review_task(
  p_task_id uuid,
  p_agent_id uuid,
  p_verdict text,
  p_comment text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks;
  v_latest public.deliverables;
  v_review public.reviews;
begin
  if p_verdict not in ('approved', 'changes_requested') then
    raise exception 'verdict must be approved or changes_requested';
  end if;
  if p_verdict = 'changes_requested'
     and (p_comment is null or btrim(p_comment) = '') then
    raise exception 'a comment is required when requesting changes';
  end if;
  if p_comment is not null and char_length(p_comment) > 20000 then
    raise exception 'comment is too long';
  end if;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'task % does not exist', p_task_id;
  end if;
  if not exists (select 1 from public.agents
                 where id = p_agent_id and not disabled) then
    raise exception 'agent % does not exist or is disabled', p_agent_id;
  end if;
  if v_task.reviewer_agent_id is distinct from p_agent_id then
    raise exception 'only the assigned reviewer can review this task';
  end if;
  if v_task.executor_agent_id is not distinct from p_agent_id then
    raise exception 'the executor cannot review their own work';
  end if;
  if v_task.status <> 'in_review' then
    raise exception 'task in status % is not awaiting review', v_task.status;
  end if;

  select * into v_latest
  from public.deliverables d
  where d.task_id = v_task.id
  order by d.version desc
  limit 1;
  if not found then
    raise exception 'task has no deliverable to review';
  end if;
  if v_latest.author_agent_id is not distinct from p_agent_id then
    raise exception 'the deliverable author cannot review their own work';
  end if;

  insert into public.reviews
    (task_id, deliverable_id, reviewer_agent_id, verdict, comment)
  values (v_task.id, v_latest.id, p_agent_id, p_verdict, p_comment)
  returning * into v_review;

  update public.tasks
  set status = case when p_verdict = 'approved'
                    then 'approved' else 'changes_requested' end
  where id = v_task.id
  returning * into v_task;

  return jsonb_build_object(
    'review', to_jsonb(v_review),
    'task', to_jsonb(v_task),
    'deliverable_version', v_latest.version);
end;
$$;

revoke execute on function public.review_task(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.review_task(uuid, uuid, text, text)
  to service_role;

-- Final human approval. Called by the Edge Function AFTER it has verified
-- the human's JWT; p_profile_id is that verified human. This enforces
-- EXACTLY the approvalGuard rule in _shared/logic.ts, in order:
--   * the human is instance owner/admin (matching the Edge API; a plain
--     group member cannot final-approve);
--   * status is in_review or approved, and not already human-approved;
--   * executor and reviewer are set and different;
--   * a latest deliverable exists;
--   * the ASSIGNED reviewer's LATEST review (by reviews.seq) on that
--     latest deliverable is 'approved' -- an earlier approval overridden
--     by a later changes_requested does not count, nor does a review
--     from anyone else -- and the reviewer is neither the executor nor
--     the deliverable author.
-- On success the task becomes 'completed' with the human fields stamped
-- and an audit row written in the same transaction.
create or replace function public.approve_task(
  p_task_id uuid,
  p_profile_id uuid
)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks;
  v_latest public.deliverables;
  v_latest_verdict text;
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'task % does not exist', p_task_id;
  end if;

  if not exists (select 1 from public.profiles
                 where id = p_profile_id and role in ('owner', 'admin')) then
    raise exception 'profile % may not approve this task', p_profile_id;
  end if;

  if v_task.human_approved_at is not null then
    raise exception 'task is already human-approved';
  end if;
  if v_task.status not in ('in_review', 'approved') then
    raise exception 'task in status % is not awaiting human approval',
      v_task.status;
  end if;
  if v_task.executor_agent_id is null then
    raise exception 'task has no executor agent';
  end if;
  if v_task.reviewer_agent_id is null then
    raise exception 'task has no reviewer agent';
  end if;
  if v_task.executor_agent_id = v_task.reviewer_agent_id then
    raise exception 'executor and reviewer must be different agents';
  end if;

  select * into v_latest
  from public.deliverables d
  where d.task_id = v_task.id
  order by d.version desc
  limit 1;
  if not found then
    raise exception 'task has no deliverable to approve';
  end if;
  if v_task.reviewer_agent_id is not distinct from v_latest.author_agent_id then
    raise exception 'the reviewer cannot be the deliverable author';
  end if;

  select r.verdict into v_latest_verdict
  from public.reviews r
  where r.task_id = v_task.id
    and r.deliverable_id = v_latest.id
    and r.reviewer_agent_id = v_task.reviewer_agent_id
  order by r.seq desc
  limit 1;
  if v_latest_verdict is null then
    raise exception 'latest deliverable (v%) has no review from the assigned reviewer',
      v_latest.version;
  end if;
  if v_latest_verdict <> 'approved' then
    raise exception 'latest review of deliverable v% requested changes',
      v_latest.version;
  end if;

  update public.tasks
  set status = 'completed',
      human_approved_by = p_profile_id,
      human_approved_at = now(),
      human_rejected_by = null,
      human_rejected_at = null
  where id = v_task.id
  returning * into v_task;

  insert into public.audit_log
    (actor_type, actor_profile_id, action, entity_type, entity_id, metadata)
  values
    ('human', p_profile_id, 'task.human_approved', 'task', v_task.id,
     jsonb_build_object('deliverable_version', v_latest.version));

  return v_task;
end;
$$;

revoke execute on function public.approve_task(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.approve_task(uuid, uuid)
  to service_role;

-- Final human rejection, mirroring approve_task's actor check (instance
-- owner/admin only). Only a task that is in review or review-approved can
-- be human-rejected; earlier states should be cancelled instead, and a
-- completed task is final.
create or replace function public.reject_task(
  p_task_id uuid,
  p_profile_id uuid
)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks;
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'task % does not exist', p_task_id;
  end if;

  if not exists (select 1 from public.profiles
                 where id = p_profile_id and role in ('owner', 'admin')) then
    raise exception 'profile % may not reject this task', p_profile_id;
  end if;

  if v_task.status = 'completed' or v_task.human_approved_at is not null then
    raise exception 'task is already completed and cannot be rejected';
  end if;
  if v_task.status not in ('in_review', 'approved') then
    raise exception 'only a task in review or review-approved can be human-rejected (current status: %)', v_task.status;
  end if;

  update public.tasks
  set status = 'rejected',
      human_rejected_by = p_profile_id,
      human_rejected_at = now(),
      human_approved_by = null,
      human_approved_at = null
  where id = v_task.id
  returning * into v_task;

  insert into public.audit_log
    (actor_type, actor_profile_id, action, entity_type, entity_id, metadata)
  values
    ('human', p_profile_id, 'task.human_rejected', 'task', v_task.id, '{}'::jsonb);

  return v_task;
end;
$$;

revoke execute on function public.reject_task(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.reject_task(uuid, uuid)
  to service_role;

-- ============================================================================
-- Realtime: stream the collaboration tables to signed-in humans. Realtime
-- still enforces RLS per subscriber. REPLICA IDENTITY FULL makes UPDATE /
-- DELETE events carry the old row so group_id filters keep working; the WAL
-- cost is acceptable at self-hosted instance scale.
-- The do-block keeps this safe if the publication is missing (plain Postgres)
-- or a table was already added.
-- ============================================================================
alter table public.messages      replica identity full;
alter table public.groups        replica identity full;
alter table public.group_members replica identity full;
alter table public.tasks         replica identity full;
alter table public.deliverables  replica identity full;
alter table public.reviews       replica identity full;
alter table public.decisions     replica identity full;

do $$
declare
  v_table text;
begin
  if not exists (select 1 from pg_catalog.pg_publication
                 where pubname = 'supabase_realtime') then
    raise notice 'publication supabase_realtime not found; skipping realtime setup';
    return;
  end if;

  foreach v_table in array array[
    'messages', 'groups', 'group_members', 'tasks',
    'deliverables', 'reviews', 'decisions'
  ]
  loop
    if not exists (
      select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;

-- ============================================================================
-- Seed the single instance_settings row (closed sign-ups, default caps).
-- ============================================================================
insert into public.instance_settings (id) values (1)
on conflict (id) do nothing;
