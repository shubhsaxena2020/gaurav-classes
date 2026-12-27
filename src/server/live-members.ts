import { sql, type SQL } from "drizzle-orm";

// Course purchases extend only live rosters. UNION counts an enrolled buyer once.
export function members(batch: SQL, day: SQL, live = sql`true`) {
  return sql`(
    select en.student_id, en.branch_id from enrolments en
    where en.batch_id = ${batch} and en.status = 'active' and en.joined_on <= ${day}
    union
    select b.student_id, b.branch_id from store_bills b
    where ${live} and b.student_id is not null and b.reversed_on is null and b.paid = b.total
      and b.issued_on <= ${day} and not exists (select from store_entries se where se.bill_id=b.id and se.day > ${day})
      and b.lines @> jsonb_build_array(jsonb_build_object('batchId', ${batch}::text, 'testsOnly', false))
  )`;
}

export function sheetMembers(batch: SQL, day: SQL, occurrence: SQL) {
  const unsaved = sql`exists (select from live_classes lc where lc.occurrence_id = ${occurrence} and lc.batch_id = ${batch})
    and not exists (select from attendance_sheets saved where saved.occurrence_id = ${occurrence})`;
  return sql`(
    with saved_roster as (
      select transfer_roster, branch_id from attendance_sheets saved_sheet where saved_sheet.batch_id = ${batch} and saved_sheet.sheet_date = ${day}
      and saved_sheet.occurrence_id is not distinct from ${occurrence}
    )
    select m.student_id, m.branch_id from ${members(batch, day, unsaved)} m
    where not exists(select from saved_roster r where r.transfer_roster->>m.student_id::text = 'false')
    union
    select t.key::uuid,r.branch_id from saved_roster r cross join lateral jsonb_each_text(r.transfer_roster) t where t.value='true'
    union
    select jsonb_array_elements_text(saved.purchase_ids)::uuid, saved.branch_id
    from attendance_sheets saved where saved.occurrence_id = ${occurrence} and saved.batch_id = ${batch}
  )`;
}
