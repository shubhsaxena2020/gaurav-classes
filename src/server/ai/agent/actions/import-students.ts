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

function photoGrid(text:string) {
  // Keep uncertain cells visible for correction. Never infer a missing digit.
  return text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !/^[| :\-]+$/.test(s)).map(line=>{
    if(line.includes("|")) return line.replace(/^\||\|$/g,"").split("|").map(v=>v.trim());
    if(line.includes("\t")) return line.split("\t").map(v=>v.trim());
    if(line.includes(",")) return line.split(",").map(v=>v.trim());
    const parts=line.split(/\s{2,}/);
    if(parts.length>1) return parts;
    const row=line.match(/^(.+?)\s+((?:\+91\s*)?\d{10}|\[unclear\])(?:\s+(.+))?$/i);
    return row ? row.slice(1).map(v=>v??"") : line.split(/\s+/);
  });
}

function readRows(grid:string[][], numbers?:number[]) {
  const headers=grid.map(row=>row.map(cell=>aliases.get(normal(cell))));
  const start=headers.findIndex(row=>row.includes("name") && row.includes("phone"));
  if(start<0) throw new Ask("Include a student name and mobile column. Batch is optional.");
  const keys=headers[start].filter((k):k is string=>!!k);
  if(new Set(keys).size!==keys.length) throw new Ask("Two columns describe the same field. Keep just one of each.");
  const rows=grid.slice(start+1).map((cells,i)=>{
    const v=Object.fromEntries(columns.map(c=>[c.key,cells[headers[start].indexOf(c.key)]?.trim() ?? ""]));
    v.name=v.name.replace(/^([^,]+),\s*([^,]+)$/,"$2 $1").trim();
    for(const key of ["phone","guardian_phone"]) {
      if(/^\d+(\.\d+)?e\+?\d+$/i.test(v[key]) && Number.isSafeInteger(Number(v[key]))) v[key]=String(Number(v[key]));
    }
    return {line:numbers?.[start+i+1] || start+i+2,v,cells};
  });
  if(!rows.length || rows.length>KINDS.students.maxRows) throw new Ask("Choose a sheet with 1 to 10,000 students.");
  return {keys,rows,header:grid[start],ignored:headers[start].flatMap((key,i)=>!key && grid[start][i] ? [i+1] : [])};
}

const partsOf=(s:string):string[]=>normal(s).match(/[\p{L}\p{M}\d]+/gu) ?? [];
function similarName(a:string,b:string) {
  const x=partsOf(a).sort().join(" "), y=partsOf(b).sort().join(" ");
  if(x===y) return true;
  if(Math.abs(x.length-y.length)>1 || Math.min(x.length,y.length)<4) return false;
  let i=0;
  while(i<x.length && x[i]===y[i]) i++;
  return x.slice(i+Number(x.length>=y.length))===y.slice(i+Number(y.length>=x.length));
}

function matchGroup<T extends {name:string}>(name:string, groups:T[]) {
  const exact=groups.filter(b=>normal(b.name)===normal(name));
  if(exact.length) return exact.length===1 ? exact[0] : undefined;
  const words=partsOf(name);
  if(words.length<2) return;
  const candidates=groups.filter(b=>{
    const target=partsOf(b.name);
    return target.length>=2 && words.some(w=>w.length>1 && target.includes(w)) &&
      words.every((w,i)=>target[i]===w || (w.length===1 && /\p{L}/u.test(w) && target[i]?.startsWith(w)) ||
        (i>=target.length && /^\d+$/.test(w) && !target.some(t=>/^\d+$/.test(t))));
  });
  return candidates.length===1 ? candidates[0] : undefined;
}

type Excluded = {line:number; cells:string[]; reasons:string[]};
async function correctionFile(c:ToolCtx, header:string[], excluded:Excluded[]) {
  const {createFile}=await import("../documents/store");
  const columns=["Source row",...header,"Reason"].map((label,i)=>({key:"c"+i,label:label||"Column "+i,type:"text" as const}));
  const rows=excluded.map(r=>[String(r.line),...Array.from({length:header.length},(_,i)=>r.cells[i]??""),r.reasons.join(" · ")]);
  const card=await createFile(c,{title:"Students left out",date:todayIST(c.now),blocks:[{
    type:"table",title:"Correct and attach again",basis:"These rows were left out of the import.",columns,rows,
  }]},"xlsx");
  c.emit?.({type:"card",card});
}

// Only ids and a fingerprint go into Undo. Never accept a list of ids from the model.
async function snapshot(db:DB, branchId:string, ids:string[]) {
  const pupils=await db.select().from(students).where(and(eq(students.branchId,branchId),inArray(students.id,ids))).orderBy(students.id);
  const memberships=await db.select().from(enrolments).where(inArray(enrolments.studentId,ids)).orderBy(enrolments.id);
  return createHash("sha256").update(JSON.stringify([pupils,memberships])).digest("hex");
}

export const importStudents = action("import_students","Import students from the attached list","imports.manage",
  z.strictObject({branch:text.optional(),file:z.uuid(),part:z.number().int().nonnegative()}),
  async(c,v)=>{
    const centre=await branch(c,v.branch);
    const file=await attachment(c.db,c.scope,v.file);
    const part=file.parts?.[v.part];
    const grid=part?.grid ?? (part?.picture ? photoGrid(part.text) : undefined);
    if(!grid) throw new Ask("Attach a student table with name and mobile columns.");
    const {rows,keys,ignored,header}=readRows(grid,part?.rowNumbers);
    const apply={scope:c.scope,branchId:centre.id};
    const checked=await KINDS.students.validate(c.db,apply,rows);
    const groups=await c.db.select({id:batches.id,name:batches.name,free:sql<number>`${batches.capacity} -
      (select count(*)::int from enrolments e where e.batch_id=${batches.id} and e.status='active')`})
      .from(batches).where(and(eq(batches.branchId,centre.id),eq(batches.active,true),isNull(batches.deletedAt)));
    const known=await c.db.select({name:students.name,phone:students.phone}).from(students)
      .where(and(eq(students.branchId,centre.id),isNull(students.deletedAt)));
    const byPhone=Map.groupBy(known,s=>s.phone);
    const excluded:Excluded[]=[], links:{line:number;batchId:string}[]=[];
    const proposed=new Map<string,number>(), shared:number[]=[], scientific:number[]=[];
    const accepted=checked.rows.filter((row,i)=>{
      const {line,v,cells}=rows[i];
      const reasons=row.errors.map(e=>e.reason);
      if(row.status==="exists") reasons.push("Student and mobile already recorded.");
      if(Object.values(v).some(s=>/\[formula omitted\]|\[unclear\]/i.test(s))) reasons.push("Replace formulas or unclear entries with values.");
      if(v.phone.replace(/\D/g,"").length>=20) reasons.push("Two numbers in one cell. Choose one student mobile.");
      const phone=String(row.data.phone), name=String(row.data.name);
      const others=byPhone.get(phone) ?? [];
      if(row.status==="new" && others.some(s=>similarName(name,s.name))) reasons.push("Possible duplicate with a spelling change and the same mobile. Check both names.");
      const requested=v.batch || (!keys.includes("batch") && partsOf(v.class).length>=2 ? v.class : "");
      const group=requested ? matchGroup(requested,groups) : undefined;
      if(requested && !group && (v.batch || /\(\w\)|\d+\s*-\s*\d+/.test(requested))) reasons.push("Unknown or ambiguous batch.");
      if(group && group.free<=0) reasons.push("No seat available.");
      if(reasons.length) { excluded.push({line,cells,reasons}); return false; }
      if(others.length) shared.push(line);
      others.push({phone,name});
      byPhone.set(phone,others);
      if(cells.some(s=>/^\d+(\.\d+)?e\+?\d+$/i.test(s))) scientific.push(line);
      if(group) {
        group.free--;
        links.push({line,batchId:group.id});
        if(!v.batch || normal(group.name)!==normal(requested)) {
          const key=requested+" → "+group.name;
          proposed.set(key,(proposed.get(key)??0)+1);
        }
      }
      return true;
    });
    const mapping="Recognised "+keys.join(", ")+(ignored.length?". Ignored column numbers "+ignored.join(", "):"");
    const issues=excluded.flatMap(r=>r.reasons.map(reason=>reason.replace(/as row \d+ of this file/,"in this file")));
    const summary=Array.from(Map.groupBy(issues,r=>r),([reason,all])=>all.length+" × "+reason);
    const checks=excluded.slice(0,10).map(r=>"Row "+r.line+" · "+r.reasons.join(" "));
    if(excluded.length && !c.actionId) await correctionFile(c,header,excluded);
    if(!accepted.length) throw new Ask(["Nothing saved. Correct and attach again.",mapping,...summary,...checks].join("\n"));
    const joinedOn=todayIST(c.now);
    const detail=[
      "Import "+accepted.length+" correct students, leave out "+excluded.length+". "+links.length+" enrolments on "+joinedOn+". No fees assigned.",
      mapping,"Ready"+(accepted.length>10?" (first 10)":"")+" · "+accepted.slice(0,10).map(r=>r.line+" "+r.data.name).join(", "),
      ...Array.from(proposed,([pair,n])=>"Proposed batch for "+n+" rows · "+pair+". Confirm to accept."),
      ...(shared.length ? ["Students share a mobile. Check for siblings or duplicate spellings at rows "+shared.slice(0,10).join(", ")+"."] : []),
      ...(scientific.length ? ["Check expanded mobile numbers against the original. Excel may have rounded rows "+scientific.slice(0,10).join(", ")+"."] : []),
      ...(part?.picture ? ["Photo · Compare each row with the original before confirming.",part.text] : []),
      ...summary,...checks,...(excluded.length ? ["All omitted rows are in Students left out.xlsx. Cancel to correct and attach again."] : []),
    ].join("\n");
    return change(centre.name+" · "+file.name,"No rows imported",detail,[accepted,links,centre.id],async db=>{
      const applied=await KINDS.students.apply(db,apply,accepted);
      if(applied.some(r=>r.status!=="created")) throw new UserError("A student was added meanwhile. Review the sheet again.");
      const saved=await db.select({id:students.id,name:students.name,phone:students.phone}).from(students)
        .where(and(eq(students.branchId,centre.id),isNull(students.deletedAt),inArray(students.phone,accepted.map(r=>String(r.data.phone)))));
      const byKey=new Map(saved.map(r=>[r.name+"|"+r.phone,r.id]));
      const ids=accepted.map(r=>byKey.get(String(r.data.name)+"|"+String(r.data.phone))!);
      const byLine=new Map(accepted.map((r,i)=>[r.line,ids[i]]));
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
