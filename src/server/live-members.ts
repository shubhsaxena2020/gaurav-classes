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
  return members(batch, day, sql`exists (select from live_classes lc where lc.occurrence_id = ${occurrence} and lc.batch_id = ${batch})`);
}
