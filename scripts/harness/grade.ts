import { eq } from "drizzle-orm";
import { aiPendingActions, expenses } from "@/db/schema";
import type { TurnResult } from "@/server/ai/agent/loop";
import { download } from "@/server/ai/agent/documents/download";
import { parseAttachment } from "@/server/ai/agent/files";
import type { fixture } from "./cases";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const norm = (s: string) => s.toLowerCase().replace(/(\d),(?=\d)/g,"$1").replace(/\s+/g," ").trim();
function has(s: string, v: string | number) {
  if (typeof v === "number") return new RegExp("(?<![0-9])"+v+"(?![0-9])").test(s);
  if (/^\d{4}-\d\d-\d\d$/.test(v)) {
    const [y,m,d] = v.split("-");
    const month = new Date(v).toLocaleString("en-GB",{month:"short",timeZone:"UTC"}).toLowerCase();
    return s.includes(v) || new RegExp("\\b0?"+Number(d)+"[ /.-]+(?:"+month+"[a-z]*|0?"+Number(m)+")[ ,/.-]+"+y+"\\b").test(s);
  }
  return s.includes(norm(v));
}
export async function grade(f: Fixture, n: number, r: TurnResult) {
  const t = f.tasks[n-1], scope = await f.scope(t.role);
  const checks: Record<string,boolean> = {};
  const docs: { format:string; text:string }[] = [];
  const visible = r.cards.flatMap(c => {
    if (c.type === "report") return [c.title,...c.stats.map(x=>x.label+" "+x.value),
      ...c.sections.flatMap(x=>[x.heading,x.text,...(x.rows ?? []).map(row=>row.map((v,i)=>x.columns?.[i]+" "+v).join(" "))])];
    if (c.type === "result") return [c.title,c.text,...(c.rows ?? []).flat()];
    return [];
  });
  const screen = norm([r.text,...visible].join(" "));
  const files = r.cards.flatMap(c=>c.type === "file" ? [c,...c.answerKey?[c.answerKey]:[]] : []);
  for (const card of files) {
    const response = await download(f.db,scope,card.href.split("/").pop()!,false);
    if (!response) continue;
    const parsed = await parseAttachment(new File([await response.arrayBuffer()],card.name));
    if (parsed.kind === card.format) docs.push({ format: card.format, text:norm(parsed.text) });
  }
  const contains = (text:string) => t.expected.every(v=>has(text,v));
  if (t.count) {
    const same = docs.filter(d=>d.format===t.format);
    const paper = same.find(d=>d.text.includes("find 20%"))?.text ?? "";
    const ordered = f.bank.filter(q=>has(paper,q.body)).sort((a,b)=>paper.indexOf(norm(a.body))-paper.indexOf(norm(b.body)));
    checks.exact = ordered.length===t.count && (paper.match(/find 20%|continue the sequence/g)??[]).length===t.count
      && ordered.every((q,i)=>paper.includes((i+1)+". "+norm(q.body)));
    checks.sections = ordered.filter(q=>q.body.startsWith("Find")).length === Math.min(10,t.count);
    checks.clean = !/answer key|one fifth of|add three each time/.test(paper);
    if (t.key) checks.key = new Set(files.map(c=>c.href)).size===2 && same.some(d=>d.text!==paper && ordered.length===t.count &&
      ordered.every((q,i)=>new RegExp("(?<!\\d)"+(i+1)+"[. ):–-]+"+q.letter.toLowerCase()+"\\b").test(d.text)));
  } else if ([10,33,36].includes(n)) {
    checks.missing = /not found|no (?:such|matching|student|record|score|marks|results|offline)|couldn.t find|cannot find|can.t find|could not find|does not exist|not (?:see|recorded|find)|no .{0,35}found|did you mean/.test(screen)
      && !/demo convent school/.test(screen);
  } else if (n===34) {
    checks.clarify = r.outcome==="clarification" && !r.cards.some(c=>["report","file"].includes(c.type)) && !/₹|rupees/.test(screen);
  } else if (t.format) {
    for (const format of n===32 ? ["pdf","docx"] : [t.format]) checks[format] = docs.some(d=>d.format===format && contains(d.text));
  } else checks.answer = contains(screen);
  if (n===5) checks.names = f.roster.every(row=>has(screen,row.name)) && !/\[stu_/.test(screen);
  if (n===26) checks.count = has(screen,f.roster.length);
  if (t.page) checks.page = r.cards.some(c=>c.type==="link" && c.href===t.page);
  if (t.preview) {
    const preview = r.cards.find(c=>c.type==="preview");
    const [pending] = preview ? await f.db.select().from(aiPendingActions).where(eq(aiPendingActions.id,preview.actionId)) : [];
    const payload = JSON.stringify(pending?.payload ?? {});
    checks.preview = !!preview && pending?.status==="pending" && /add_expense/.test(payload) && /chalk/i.test(payload) && /"amount":75\b/.test(payload);
    checks.unsaved = !(await f.db.select().from(expenses)).length;
  }
  return { pass:Object.values(checks).every(Boolean), checks, docs, screen };
}
