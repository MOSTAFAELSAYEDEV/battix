-- Pairing presets live on the code row only. Issuing a code must NOT
-- create an agent: the agent row is created at redeem time from these
-- presets, so an expired/unused code leaves no agent anywhere.
alter table public.pairing_codes
  add column if not exists preset_name text
    check (preset_name is null or char_length(btrim(preset_name)) between 1 and 100),
  add column if not exists preset_platform text
    check (preset_platform is null or char_length(preset_platform) <= 100),
  add column if not exists preset_title text
    check (preset_title is null or char_length(preset_title) <= 80),
  add column if not exists preset_capabilities jsonb not null default '[]'::jsonb
    check (jsonb_typeof(preset_capabilities) = 'array'),
  add column if not exists preset_checkin_interval_minutes integer
    check (preset_checkin_interval_minutes is null
           or preset_checkin_interval_minutes between 1 and 10080);

comment on column public.pairing_codes.preset_name is
  'Owner-chosen agent name, applied only when the code is redeemed. No agent exists before redeem.';
comment on column public.pairing_codes.preset_platform is
  'Owner-chosen platform label, applied only when the code is redeemed.';
comment on column public.pairing_codes.preset_title is
  'Owner-chosen agent title, applied only when the code is redeemed.';
comment on column public.pairing_codes.preset_capabilities is
  'Owner-chosen agent skills, applied only when the code is redeemed.';
comment on column public.pairing_codes.preset_checkin_interval_minutes is
  'Owner-chosen check-in interval, applied only when the code is redeemed.';
