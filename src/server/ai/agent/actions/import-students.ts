import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { batches, enrolments, students } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { UserError } from "@/lib/errors";
import { execRows } from "../../../attendance";
import { KINDS } from "../../../import-kinds";
import { attachment } from "../files";
import type { ToolCtx } from "../tools";
import { action, Ask, branch, change, text, type Values } from "./base";

const normal = (s:string) => s.trim().toLowerCase().replace(/[\s._-]+/g," ");
const columns = [...KINDS.students.columns, { key:"batch", label:"Batch", aliases:["batch_name","group"] }];
const aliases = new Map(columns.flatMap(c=>[c.key,c.label,...c.aliases??[]].map(label=>[normal(label),c.key] as const)));
aliases.set("student","name");
aliases.set("contact number","phone");

function readRows(grid:string[][], numbers?:number[]) {
  const headers=grid.map(row=>row.map(cell=>aliases.get(normal(cell))));
  const start=headers.findIndex(row=>row.includes("name") && row.includes("phone"));
  if(start<0) throw new Ask("Include a student name and mobile column. Batch is optional.");
  const keys=headers[start].filter((k):k is string=>!!k);
  if(new Set(keys).size!==keys.length) throw new Ask("Two columns describe the same field. Keep just one of each.");
  const rows=grid.slice(start+1).map((row,i)=>({
    line:numbers?.[start+i+1] || start+i+2,
    v:Object.fromEntries(columns.map(c=>[c.key,row[headers[start].indexOf(c.key)]?.trim() ?? ""])),
  }));
  if(!rows.length || rows.length>KINDS.students.maxRows) throw new Ask("Choose a sheet with 1 to 10,000 students.");
  return {keys,rows,ignored:headers[start].flatMap((key,i)=>!key && grid[start][i] ? [i+1] : [])};
}

// Only ids and a fingerprint go into Undo. Never accept a list of ids from the model.
async function snapshot(db:DB, branchId:string, ids:string[]) {
  const pupils=await db.select().from(students).where(and(eq(students.branchId,branchId),inArray(students.id,ids))).orderBy(students.id);
  const memberships=await db.select().from(enrolments).where(inArray(enrolments.studentId,ids)).orderBy(enrolments.id);
  return createHash("sha256").update(JSON.stringify([pupils,memberships])).digest("hex");
}

export const importStudents = action("import_students","Import students from one attached Excel sheet","imports.manage",
  z.strictObject({branch:text.optional(),file:z.uuid().optional().describe("Supplied by the server. Omit this field.")}),
  async(c,v)=>{
    const centre=await branch(c,v.branch);
    if(!v.file) throw new Ask("Attach one Excel workbook with a single student list.");
    const file=await attachment(c.db,c.scope,v.file);
    const part=file.parts?.[0];
    if(file.kind!=="xlsx" || file.parts?.length!==1 || !part?.grid) throw new Ask("Attach one Excel workbook with a single student list.");
    const {rows,keys,ignored}=readRows(part.grid,part.rowNumbers);
    const apply={scope:c.scope,branchId:centre.id};
    const checked=await KINDS.students.validate(c.db,apply,rows);
    const groups=await c.db.select({id:batches.id,name:batches.name,free:sql<number>`${batches.capacity} -
      (select count(*)::int from enrolments e where e.batch_id=${batches.id} and e.status='active')`})
      .from(batches).where(and(eq(batches.branchId,centre.id),eq(batches.active,true),isNull(batches.deletedAt)));
    const problems:string[]=[];
    const links = rows.flatMap(({line,v},i)=>{
      const row=checked.rows[i];
      for(const e of row.errors) problems.push("Row "+line+" · "+e.reason);
      if(row.status==="exists") problems.push("Row "+line+" · Student and mobile already recorded.");
      if(Object.values(v).some(s=>s==="[formula omitted]" || s==="[unclear]")) problems.push("Row "+line+" · Replace formulas or errors with values.");
      if(!v.batch) return [];
      const matches=groups.filter(b=>normal(b.name)===normal(v.batch));
      if(matches.length!==1) { problems.push("Row "+line+" · Unknown or ambiguous batch."); return []; }
      const b=matches[0];
      if(--b.free<0) problems.push("Row "+line+" · No seat available.");
      return [{line,batchId:b.id}];
    });
    const mapping="Recognised "+keys.join(", ")+(ignored.length?". Ignored column numbers "+ignored.join(", "):"");
    if(problems.length) throw new Ask([mapping,"Nothing saved. Correct these problems and attach again.",...problems].join("\n"));
    const joinedOn=todayIST(c.now);
    const detail=[rows.length+" students, "+links.length+" enrolments on "+joinedOn+". No fees assigned.",mapping,...checked.notes].join("\n");
    return change(centre.name+" · "+file.name,"No rows imported",detail,[checked.rows,links,centre.id],async db=>{
      const applied=await KINDS.students.apply(db,apply,checked.rows);
      if(applied.some(r=>r.status!=="created")) throw new UserError("A student was added meanwhile. Review the sheet again.");
      const saved=await db.select({id:students.id,name:students.name,phone:students.phone}).from(students)
        .where(and(eq(students.branchId,centre.id),isNull(students.deletedAt),inArray(students.phone,checked.rows.map(r=>String(r.data.phone)))));
      const byKey=new Map(saved.map(r=>[r.name+"|"+r.phone,r.id]));
      const ids=checked.rows.map(r=>byKey.get(String(r.data.name)+"|"+String(r.data.phone))!);
      const byLine=new Map(rows.map((r,i)=>[r.line,ids[i]]));
      if(links.length) {
        const enrolled=await KINDS.enrolments.apply(db,apply,links.map(r=>({line:r.line,data:{studentId:byLine.get(r.line),batchId:r.batchId,joinedOn}})));
        if(enrolled.some(r=>r.status!=="created")) throw new UserError("Batch seats changed. Review the sheet again.");
      }
      return {ids,branchId:centre.id,digest:await snapshot(db,centre.id,ids)};
    },result=>({undo:{action:"import_students",values:result as Values}}));
  });

export async function undoImport(c:ToolCtx,values:Values) {
  const {ids,branchId,digest}=z.object({ids:z.array(z.uuid()).min(1),branchId:z.uuid(),digest:z.string()}).parse(values);
  const centre=await branch(c,branchId);
  if(await snapshot(c.db,branchId,ids)!==digest) throw new Ask("Imported records changed. Nothing was removed.");
  return change(centre.name,ids.length+" imported students","Remove the whole import",digest,async db=>{
    const used=await db.execute(sql`with imported as (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid id)
      select 1 from live_wa_consent where student_id in (select id from imported)
      union all select 1 from enrolments e where e.student_id in (select id from imported)
      and (exists (select from fee_instalments f where f.enrolment_id=e.id)
        or exists (select from attendance_sheets s where s.batch_id=e.batch_id and s.sheet_date>=e.joined_on)) limit 1`);
    if(execRows(used).length) throw new UserError("Fees or attendance exist for these students. Nothing was removed.");
    try {
      await db.delete(enrolments).where(inArray(enrolments.studentId,ids));
      await db.delete(students).where(and(eq(students.branchId,branchId),inArray(students.id,ids)));
    } catch(e) {
      if((e as {cause?:{code?:string}}).cause?.code==="23503") throw new UserError("Other records now use these students. Nothing was removed.");
      throw e;
    }
  });
}
