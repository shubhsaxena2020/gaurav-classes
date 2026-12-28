import { sql, type SQL } from "drizzle-orm";
import { payments, refunds } from "@/db/schema";
import { branchCond } from "../../../scope";
import { todayIST } from "@/lib/money";
import { workableBatches } from "../../../access";
import { execRows } from "../../../attendance";
import type { ToolCtx } from "../tools";
import type { Dataset, Range, Row } from "./base";
import { scoreFacts } from "./scores";
import type { Query } from "./query";

function roster(sheets:SQL){
  return sql`with sheets as (${sheets}), members as (
      select sh.id, sh.batch_id, sh.branch_id, sh.sheet_date, en.student_id from sheets sh
      join enrolments en on en.batch_id=sh.batch_id and en.status='active' and en.joined_on<=sh.sheet_date
        and not (sh.transfer_roster ? en.student_id::text)
      union
      select sh.id,sh.batch_id,sh.branch_id,sh.sheet_date,t.key::uuid from sheets sh
      cross join lateral jsonb_each_text(sh.transfer_roster) t where t.value='true'
      union
      select sh.id,sh.batch_id,sh.branch_id,sh.sheet_date,buyer.id::uuid from sheets sh
      cross join lateral jsonb_array_elements_text(sh.purchase_ids) buyer(id) where sh.occurrence_id is not null
    )`;
}

// Collapse four weeks before returning rows to the assistant. A purchase and a transfer can refer to the same pupil.
export async function weekdayCounts(ctx:ToolCtx, from:string, to:string, weekday:number, byBatch:boolean, batchId?:string) {
  const ids=(await workableBatches(ctx.db,ctx.scope)).filter(b=>!batchId || batchId===b.id).map(b=>b.id);
  if(!ids.length) return [];
  const sheets=sql`select id,batch_id,branch_id,sheet_date,occurrence_id,purchase_ids,transfer_roster from attendance_sheets
    where counts and sheet_date between ${from} and ${to} and batch_id in (${sql.join(ids.map(id=>sql`${id}::uuid`),sql`,`)})`;
  return execRows<{student_id:string;student:string;batch_id:string;batch:string;focus:boolean;classes:number;absent:number}>(
    await ctx.db.execute(sql`${roster(sheets)}
      select ${byBatch?sql`b.id batch_id,b.name batch`:sql`s.id student_id,s.name student`},
        extract(isodow from m.sheet_date)=${weekday} as focus, count(*)::int classes, count(x.sheet_id)::int absent
      from members m join students s on s.id=m.student_id and s.branch_id=m.branch_id and s.active and s.deleted_at is null
      join batches b on b.id=m.batch_id and b.branch_id=m.branch_id
      left join attendance_exceptions x on x.sheet_id=m.id and x.student_id=m.student_id and x.code='absent'
      group by 1,2,3`));
}

// Only catalogue columns and fixed operators enter this statement. Group the day rows, not individual exceptions.
export async function groupedRows(ctx: ToolCtx, ds: Dataset, range: Range, q: Query) {
  const money = ds.name==="payments";
  const exams = ds.name === "test_results" || ds.name === "topics";
  if ((!money && !exams && !["attendance", "batch_attendance", "submissions"].includes(ds.name)) || !ds.columns.some(c => c.key === "student_id" || c.key === "batch_id")) return;
  const allowed = new Set(ds.columns.map(c => c.key));
  const groups = (q.group_by ?? []).map(g => typeof g === "string" ? { column: g, period: undefined } : g);
  const measures = q.measures?.length ? q.measures : [{ column: "*", fn: "count" } as const];
  if (groups.some(g => !allowed.has(g.column)) || measures.some(m => !allowed.has(m.column) && !(m.fn === "count" && m.column === "*"))) return;
  if (money && (q.filters?.length || range.studentIds || range.batchIds || groups.some(g=>!["date","mode","kind"].includes(g.column)) ||
    measures.some(m=>m.fn!=="sum" || !["net","received","refunded"].includes(m.column)))) return;
  const keys = groups.map(g => {
    const k = sql.identifier(g.column);
    if (g.period === "month") return sql`to_char(${k}::date,'YYYY-MM') as ${k}`;
    if (g.period === "week") return sql`date_trunc('week',${k}::date)::date::text as ${k}`;
    return sql`${k}`;
  });
  const values = measures.map(m => {
    const k = sql.identifier(m.column);
    const alias = sql.identifier(m.column === "*" ? "count" : m.fn + "_" + m.column);
    if (m.fn === "count_distinct") return sql`count(distinct ${k})::int as ${alias}`;
    if (m.fn === "count") return sql`count(${m.column === "*" ? sql`*` : k})::int as ${alias}`;
    if (m.fn==="weighted")
      return sql`round(100.0*(sum(classes)-sum(absent))/nullif(sum(classes),0),1)::float8 as ${alias}`;
    if (exams && m.column==="score" && m.fn==="avg")
      return sql`floor(avg(score)*100+0.5)/100 as ${alias}`;
    if (money) return sql`coalesce(sum(${k}),0)::float8 as ${alias}`;
    const expr = sql`${sql.raw(m.fn)}(${k})`;
    return ds.columns.find(c => c.key === m.column)?.type === "date" ? sql`${expr} as ${alias}` : sql`${expr}::float8 as ${alias}`;
  });
  const ids = exams || money ? [] : (await workableBatches(ctx.db, ctx.scope)).map(b => b.id).filter(id => !range.batchIds || range.batchIds.includes(id));
  const list = (items: string[]) => items.length ? sql.join(items.map(id => sql`${id}::uuid`), sql`,`) : sql`null`;
  const dates = (date: SQL) => sql`${range.from ? sql`and ${date}>=${range.from}` : sql``} ${range.to ? sql`and ${date}<=${range.to}` : sql``}`;
  const pupil = range.studentIds ? sql`and st.id in (${list(range.studentIds)})` : sql``;
  const batchOnly = ds.name === "batch_attendance";
  const tasks = ds.name === "submissions";
  const sheets = sql`select id,batch_id,branch_id,sheet_date,occurrence_id,purchase_ids,transfer_roster from attendance_sheets
      where counts and batch_id in (${list(ids)}) ${dates(sql`sheet_date`)}`;
  const ranked = [...groups,...measures,...(q.filters ?? [])].some(g=>["rank","participants","batch_average"].includes(g.column));
  let source = money ? sql`
    select student_id,received_on::text date,mode,'payment' kind,amount_paise/100.0 received,0 refunded,amount_paise/100.0 net
    from payments where ${branchCond(ctx.scope,payments.branchId) ?? sql`true`} ${dates(sql`received_on`)}
    union all
    select payments.student_id,refunded_on::text,refunds.mode,'refund',0,refunds.amount_paise/100.0,-refunds.amount_paise/100.0
    from refunds join payments on payments.id=refunds.payment_id where ${branchCond(ctx.scope,payments.branchId) ?? sql`true`}
      and ${branchCond(ctx.scope,refunds.branchId) ?? sql`true`} ${dates(sql`refunded_on`)}`
    : exams ? await scoreFacts(ctx,range,ds.name==="topics",ranked) : tasks ? sql`
    select b.name batch, st.id student_id, st.name student, h.title homework,h.subject,h.due_on::text date,
      case when d.done_at is not null then 'done' when h.due_on<${todayIST(ctx.now)} then 'overdue' else 'pending' end status,
      (d.done_at at time zone 'Asia/Kolkata')::date::text submitted
    from homework h join batches b on b.id=h.batch_id join enrolments en on en.batch_id=h.batch_id and en.status='active'
    join students st on st.id=en.student_id and st.active and st.deleted_at is null and st.branch_id=h.branch_id
    left join homework_done d on d.homework_id=h.id and d.student_id=st.id
    where h.deleted_at is null and h.batch_id in (${list(ids)}) ${dates(sql`h.due_on`)} ${pupil}` : sql`
    ${roster(sheets)}, daily as (
      select ${batchOnly ? sql`null::uuid` : sql`st.id`} student_id, m.batch_id, m.sheet_date::text date,
        count(*)::int classes,count(*) filter(where x.code is null)::int present,count(*) filter(where x.code='late')::int late,
        count(*) filter(where x.code='absent')::int absent,count(*) filter(where x.code='leave')::int "leave",count(*) filter(where x.code='medical')::int medical
      from members m join students st on st.id=m.student_id and st.branch_id=m.branch_id and st.active and st.deleted_at is null
      left join attendance_exceptions x on x.sheet_id=m.id and x.student_id=m.student_id
      where true ${pupil} group by 1,2,3
    ) select d.*, b.name batch, s.name student, round((classes-absent)*100.0/classes,1) percent,
      concat_ws(', ',case when present>0 then 'present' end,case when late>0 then 'late' end,case when absent>0 then 'absent' end,
        case when "leave">0 then 'leave' end,case when medical>0 then 'medical' end) status
      from daily d join batches b on b.id=d.batch_id left join students s on s.id=d.student_id`;
  const filters: SQL[] = [];
  for (const f of q.filters ?? []) {
    if (["student", "student_id", "batch", "batch_id"].includes(f.column) && ["is", "in", "contains"].includes(f.op)) continue;
    if (f.column === "status" && allowed.has(f.column) && ["is","not","in","contains"].includes(f.op)) {
      const statuses = (Array.isArray(f.value) ? f.value : [f.value]).map(v => String(v).toLowerCase().trim());
      if (!statuses.every(v => (tasks ? ["done","pending","overdue"] : ["present","late","absent","leave","medical"]).includes(v))) return;
      const choices = sql.join(statuses.map(s => sql`${s}`),sql`,`);
      filters.push(f.op === "contains" ? sql`strpos(status,${statuses[0]})>0` : f.op === "not" ? sql`status not in (${choices})` : sql`status in (${choices})`);
      continue;
    }
    if (!allowed.has(f.column) || !["is","not","lt","lte","gt","gte"].includes(f.op) || Array.isArray(f.value)) return;
    const op = { is: "=", not: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" }[f.op as "is"];
    if (!["number","percent"].includes(ds.columns.find(c => c.key === f.column)?.type ?? "") || !Number.isFinite(Number(f.value))) return;
    filters.push(sql`${sql.identifier(f.column)} ${sql.raw(op)} ${Number(f.value)}`);
  }
  // For additive reports, a cohort joining on the same date contributes one count per sheet.
  // Purchased lessons can have a different roster each time and need the full day grouping.
  let n = sql`count(*)::int`, distinct = sql`count(distinct student_id)::int`;
  if (!money && !exams && !tasks && !batchOnly && !filters.length && groups.every(g => ["date","batch","batch_id"].includes(g.column)) &&
      measures.every(m => (m.fn === "sum" && m.column !== "percent") || m.fn === "count") &&
      !execRows(await ctx.db.execute(sql`select from (${sheets}) s where transfer_roster <> '{}'::jsonb or (occurrence_id is not null and jsonb_array_length(purchase_ids)>0) limit 1`)).length) {
    const roster = sql`select en.batch_id,en.joined_on,st.id from enrolments en join students st on st.id=en.student_id
      and st.branch_id=en.branch_id and st.active and st.deleted_at is null
      where en.status='active' and en.batch_id in (${list(ids)}) ${pupil}`;
    source = sql`with sheets as (${sheets}), roster as (${roster}),
      cohorts as (select batch_id, joined_on, count(*) size from roster group by 1,2),
      sizes as (select sh.batch_id,sh.sheet_date,sum(c.size)/count(distinct sh.id) pupils,sum(c.size) size from sheets sh
        join cohorts c on c.batch_id=sh.batch_id and c.joined_on<=sh.sheet_date group by 1,2),
      exceptions as (select sh.batch_id,sh.sheet_date,count(*) marked,count(*) filter(where code='absent') absent,
        count(*) filter(where code='late') late,count(*) filter(where code='leave') excused,count(*) filter(where code='medical') medical
        from sheets sh join attendance_exceptions x on x.sheet_id=sh.id
        join roster r on r.id=x.student_id and r.batch_id=sh.batch_id and r.joined_on<=sh.sheet_date group by 1,2)
      select b.id batch_id,b.name batch,s.sheet_date::text date,s.pupils,s.size classes,
        s.size-coalesce(e.marked,0) present,coalesce(e.absent,0) absent,coalesce(e.late,0) late,
        coalesce(e.excused,0) "leave",coalesce(e.medical,0) medical
        from sizes s join batches b on b.id=s.batch_id left join exceptions e on e.batch_id=s.batch_id and e.sheet_date=s.sheet_date`;
    n = sql`coalesce(sum(pupils),0)::int`;
    measures.forEach((m,i) => {
      if (m.fn === "count") values[i] = sql`${n} as ${sql.identifier(m.column === "*" ? "count" : "count_" + m.column)}`;
    });
    distinct = sql`(select count(distinct r.id)::int from (${roster}) r join
      (select batch_id,max(date)::date last_day from filtered group by 1) d on d.batch_id=r.batch_id and r.joined_on<=d.last_day)`;
  }
  const totals = ds.columns.filter(c => (money ? c.type==="rupees" : c.type === "number") && (!exams || ["score","correct","wrong","skipped"].includes(c.key)))
    .map(c => exams && c.key!=="score" ? sql`sum(${sql.identifier(c.key)})::float8 as ${sql.identifier(c.key)}` : sql`coalesce(sum(${sql.identifier(c.key)}),0)::float8 as ${sql.identifier(c.key)}`);
  const data = execRows<{ rows: Row[]; totals: Record<string, number>; n: number; students: number }>(await ctx.db.execute(sql`
    with facts as (${source}), filtered as (select * from facts ${filters.length ? sql`where ${sql.join(filters,sql` and `)}` : sql``}),
    grouped as (select ${sql.join([...keys,...values],sql`,`)} from filtered
      ${keys.length ? sql`group by ${sql.join(keys.map((_,i) => sql.raw(String(i+1))),sql`,`)}` : sql``})
    select coalesce((select json_agg(g) from grouped g),'[]') as rows, ${n} n, ${distinct} students,
      ${totals.length ? sql`(select row_to_json(t) from (select ${sql.join(totals,sql`,`)} from filtered) t)` : sql`'{}'::json`} as totals from filtered`));
  return data[0];
}
