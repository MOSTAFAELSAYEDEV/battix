-- BATTIX upgrade: custom agent title + owner-configurable check-in interval.
-- Title is a free-text label (Leader, Tester, Researcher, ...) shown next to
-- the agent; the role enum (lead/executor/reviewer/member) still governs
-- task permissions. Check-in minimum drops from 15 to 1 minute so the owner
-- can make an agent reply faster; the default stays 15 because fast polling
-- burns Supabase free-plan Edge Function quota (~43k calls/month per agent
-- at 1 minute vs a 500k/month quota).

alter table public.agents
  add column if not exists title text
    check (title is null or char_length(btrim(title)) between 1 and 80);

alter table public.agents
  drop constraint if exists agents_checkin_interval_minutes_check;

alter table public.agents
  add constraint agents_checkin_interval_minutes_check
    check (checkin_interval_minutes >= 1);

alter table public.agents
  alter column checkin_interval_minutes set default 15;
