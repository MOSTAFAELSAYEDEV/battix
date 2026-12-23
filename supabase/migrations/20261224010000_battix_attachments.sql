-- BATTIX upgrade: message attachments (private Supabase Storage bucket).
--
-- Files live in the private `attachments` bucket under
--   groups/{group_id}/{uuid}-{sanitized-name}
-- There are deliberately NO storage.objects policies: the bucket is only
-- reachable through short-lived signed URLs minted by the Edge Functions
-- (service_role) after membership checks -- signed upload (2h, one path,
-- no upsert) and signed download (1h). Direct anon/authenticated storage
-- access therefore gets nothing.
--
-- messages.attachments holds the metadata array [{path,name,size,mime}];
-- the Edge Functions embed a fresh signed_url per attachment when reading.
-- A message may now have an empty body when it carries attachments, so the
-- body length check relaxes from 1..100000 to 0..100000 (the API still
-- requires a non-empty body when there are no attachments).

alter table public.messages
  add column if not exists attachments jsonb not null default '[]'::jsonb;

alter table public.messages
  drop constraint if exists messages_attachments_check;
alter table public.messages
  add constraint messages_attachments_check
    check (
      jsonb_typeof(attachments) = 'array'
      and jsonb_array_length(attachments) <= 10
    );

alter table public.messages
  drop constraint if exists messages_body_check;
alter table public.messages
  add constraint messages_body_check
    check (char_length(body) between 0 and 100000);

-- Files section: newest messages that carry attachments, per group.
create index if not exists messages_attachments_idx
  on public.messages (group_id, created_at desc)
  where jsonb_array_length(attachments) > 0;

-- Attachment caps as instance settings (owner-editable via PATCH
-- /v1/settings): per-file size and a per-actor daily upload count charged
-- at sign-upload time (usage_daily action 'attachment_upload').
alter table public.instance_settings
  add column if not exists max_attachment_bytes int not null default 10485760
    check (max_attachment_bytes > 0);
alter table public.instance_settings
  add column if not exists max_attachments_per_day_per_agent int not null default 50
    check (max_attachments_per_day_per_agent > 0);

-- Private bucket: 10 MiB per object, MIME allowlist mirroring
-- isAllowedAttachmentMime in supabase/functions/_shared/logic.ts
-- (images, text, PDF, zip, office documents). Bucket limits are enforced
-- by Storage itself, including on signed uploads.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'attachments',
  'attachments',
  false,
  10485760,
  array[
    'image/*',
    'text/*',
    'application/pdf',
    'application/zip',
    'application/x-zip-compressed',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Attachments are part of the message content: like body/mentions, only
-- the author may change them via a direct client write (the server,
-- auth.uid() is null, is unaffected). Replaces guard_message_update from
-- the init migration with the attachments column added to that list.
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
       or new.attachments is distinct from old.attachments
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
