-- WP-05: a record that staff sent a fee reminder for an enrolment. Source for the "unpaid after reminder" owner exception.
-- Additive and idempotent. Not in the drizzle journal (the coordinator integrates it).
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
create index if not exists harness_fee_reminders_enrolment_idx on harness_fee_reminders (enrolment_id, sent_on desc);
create index if not exists harness_fee_reminders_branch_idx on harness_fee_reminders (branch_id, sent_on);
alter table harness_fee_reminders enable row level security;
drop policy if exists harness_fee_reminders_deny_all on harness_fee_reminders;
create policy harness_fee_reminders_deny_all on harness_fee_reminders for all using (false) with check (false);
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on harness_fee_reminders from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on harness_fee_reminders from authenticated'; end if;
end $$;
