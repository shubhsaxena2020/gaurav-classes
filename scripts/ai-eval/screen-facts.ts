import { sql } from "drizzle-orm";
import { writeFileSync } from "node:fs";
import { sample } from "./round-facts";
import { studentId } from "@/db/exam-config";
import { todayIST } from "@/lib/money";

async function main() {
  const { db, facts } = await sample();
  const { rows } = await db.execute(sql`select b.name, count(distinct e.student_id)::int as n from batches b
    join enrolments e on e.batch_id=b.id where b.active and e.status='active' group by b.name`) as unknown as { rows: {name:string; n:number}[] };
  const rate = (name: string) => facts.byBatch.find(b=>b.name===name)!.attendance;
  const s = facts.numbers;
  const ledger = await db.execute(sql`select (sum(i.amount_paise)/100)::int due from fee_instalments i
    join enrolments e on e.id=i.enrolment_id where e.status='active' and e.student_id=${studentId(0)} and i.due_on < ${todayIST()}`) as unknown as {rows:{due:number}[]};
  const data = { ...s, childOverdue:ledger.rows[0].due-s.paid, total:s.paid+s.balance, gap:Math.abs(s.ssc-s.bank), bigger:s.ssc>s.bank?"ssc":"bank",
    sscRate:rate("SSC CGL Morning"), bankRate:rate("Bank PO Morning"),
    better:rate("SSC CGL Morning")>rate("Bank PO Morning")?"ssc":"bank", sizes: rows, byBatch:facts.byBatch };
  const dir = process.argv.includes("fifth") ? "web-round5" : "web-round4";
  writeFileSync("../gc-logs/"+dir+"/facts.json",JSON.stringify(data,null,2));
  console.log(s);
}
void main();
