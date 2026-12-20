-- WP-05: a record that staff sent a fee reminder for an enrolment. Source for the "unpaid after reminder" owner exception.
-- Additive and idempotent. Journal migration 0028 (plan A.4).
create table if not exists harness_fee_reminders (
  id uuid primary key default gen_random_uuid(),
  enrolment_id uuid not null references enrolments(id),
  branch_id uuid not null references branches(id),
  sent_on date not null,
  channel text not null default 'whatsapp',
  overdue_paise integer not null default 0,
  recorded_by uuid,
  created_at timestamptz not null default now()
);
-- UPGRADE PATH (H5N-10): an earlier packet had no unique key. Collapse repeated records of the SAME contact (same enrolment, day and channel) to the
-- earliest one, and repair a branch that disagrees with its enrolment, BEFORE the unique index and the branch trigger are created. Distinct days or
-- channels are different contacts and are never touched. A no-op on a clean install.
delete from harness_fee_reminders a using harness_fee_reminders b
  where a.enrolment_id = b.enrolment_id and a.sent_on = b.sent_on and a.channel = b.channel and (a.created_at, a.id) > (b.created_at, b.id);
update harness_fee_reminders r set branch_id = e.branch_id from enrolments e where e.id = r.enrolment_id and e.branch_id <> r.branch_id;
create unique index if not exists harness_fee_reminders_once_uq on harness_fee_reminders (enrolment_id, sent_on, channel);
create index if not exists harness_fee_reminders_enrolment_idx on harness_fee_reminders (enrolment_id, sent_on desc);
create index if not exists harness_fee_reminders_branch_idx on harness_fee_reminders (branch_id, sent_on);

-- The stored branch must be the enrolment's branch (readers join on both).
create or replace function harness_fee_reminders_check_branch() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from enrolments e where e.id = new.enrolment_id and e.branch_id = new.branch_id) then
    raise exception 'reminder branch does not match the enrolment branch';
  end if;
  return new;
end $$;
drop trigger if exists harness_fee_reminders_branch_trg on harness_fee_reminders;
create trigger harness_fee_reminders_branch_trg before insert or update on harness_fee_reminders for each row execute function harness_fee_reminders_check_branch();

-- The reverse direction (H5-16): when an enrolment moves branch, its reminder rows follow, so the invariant cannot be broken from the parent side.
create or replace function harness_fee_reminders_follow_enrolment() returns trigger language plpgsql as $$
begin
  if new.branch_id is distinct from old.branch_id then
    update harness_fee_reminders set branch_id = new.branch_id where enrolment_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists harness_fee_reminders_follow_trg on enrolments;
create trigger harness_fee_reminders_follow_trg after update of branch_id on enrolments for each row execute function harness_fee_reminders_follow_enrolment();

alter table harness_fee_reminders enable row level security;
drop policy if exists harness_fee_reminders_deny_all on harness_fee_reminders;
-- RESTRICTIVE: even if another permissive policy is ever added (or inherited on upgrade), this one still denies.
create policy harness_fee_reminders_deny_all on harness_fee_reminders as restrictive for all to public using (false) with check (false);
revoke all on harness_fee_reminders from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on harness_fee_reminders from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on harness_fee_reminders from authenticated'; end if;
end $$;

-- The two trigger functions are not part of the API: no role gets EXECUTE through PUBLIC (a trigger runs them without it), so they cannot be called as RPC.
revoke all on function harness_fee_reminders_check_branch() from public;
revoke all on function harness_fee_reminders_follow_enrolment() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on function harness_fee_reminders_check_branch() from anon'; execute 'revoke all on function harness_fee_reminders_follow_enrolment() from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on function harness_fee_reminders_check_branch() from authenticated'; execute 'revoke all on function harness_fee_reminders_follow_enrolment() from authenticated'; end if;
end $$;
