import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches } from "@/db/schema";
import { isUuid, workableBatches, type BatchLite } from "../../access";
import { pages } from "./datasets/base";
import { getSheet } from "../../attendance";
import { getStudent, listEnrolments, pageStudents } from "../../students";
import { branchCond, type Scope } from "../../scope";

/** A lookup that could not be settled by the code: ask the person, never guess. */
export type Clarify = { clarify: true; question: string; options: string[] };
export type Found<T> = { ok: true; value: T } | Clarify | { ok: false; error: string };

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const tokens = (s: string) => norm(s).split(" ").filter(Boolean);

/** Every query word must start a word of the haystack (or appear inside it for 3+ letters). Exact normalised equality ranks first. */
export function matchRank(query: string, hay: string): number {
  const q = tokens(query);
  const h = tokens(hay);
  if (!q.length) return 0;
  if (norm(query) === norm(hay)) return 3;
  const all = q.every((w) => h.some((x) => x.startsWith(w)) || (w.length >= 3 && norm(hay).includes(w)));
  if (!all) return 0;
  return q.every((w) => h.some((x) => x === w)) ? 2 : 1;
}

/**
 * "Never guess between matches", enforced in code. The model may complete a name the user only half typed ("Class 12" became
 * "Class 12 Science Evening"). If the user's own message does not contain the chosen name in full, and another row is explained by
 * the same words of the message at least as well, the reference is ambiguous whatever the model picked. Words the code cannot
 * compare (a message in another script) leave the model's pick alone.
 */
export function rivalsOf(userText: string | undefined, chosen: string, names: string[]): string[] {
  if (!userText) return [];
  const said = norm(userText);
  if (said.includes(norm(chosen))) return [];
  const u = new Set(tokens(userText));
  const hit = (n: string) => [...u].filter(w => tokens(n).some(t => t === w || w.length >= 3 && t.startsWith(w)));
  const mine = hit(chosen);
  if (!mine.length) return [];
  return names.filter((n) => n !== chosen && !said.includes(norm(n)) && mine.every((t) => hit(n).includes(t)));
}

function pick<T>(items: T[], query: string, label: (t: T) => string, hay: (t: T) => string, what: string): Found<T> {
  const scored = items.map((t) => ({ t, r: matchRank(query, hay(t)) })).filter((x) => x.r > 0);
  if (!scored.length) return { ok: false, error: `No ${what} matches "${query}".` };
  const best = Math.max(...scored.map((x) => x.r));
  const top = scored.filter((x) => x.r === best);
  if (top.length === 1) return { ok: true, value: top[0].t };
  return { clarify: true, question: `Which ${what} do you mean by "${query}"?`, options: top.slice(0, 6).map((x) => label(x.t)) };
}

export async function resolveBatch(db: DB, scope: Scope, text: string, userText?: string): Promise<Found<BatchLite>> {
  const all = await workableBatches(db, scope);
  if (isUuid(text)) {
    const b = all.find((x) => x.id === text);
    return b ? { ok: true, value: b } : { ok: false, error: "That batch is outside your access." };
  }
  const active = all.filter((b) => b.active);
  // The batch's own name decides first; the course and branch words are only a fallback ("SSC batch", "Kakadeo bank").
  const byName = active.filter((b) => matchRank(text, b.name) > 0);
  const r = pick(byName.length ? byName : active, text, (b) => `${b.name} (${b.branchName})`, (b) => (byName.length ? b.name : `${b.name} ${b.programmeName} ${b.branchName}`), "batch");
  if ("ok" in r && !r.ok) return { ok: false, error: `${r.error} Your batches: ${active.slice(0, 8).map((b) => b.name).join(", ") || "none"}.` };
  if ("ok" in r && r.ok) {
    const rivals = rivalsOf(userText, r.value.name, active.map((b) => b.name));
    if (rivals.length) return { clarify: true, question: `Which batch do you mean by "${text}"?`, options: [r.value, ...active.filter((b) => rivals.includes(b.name))].slice(0, 6).map((b) => `${b.name} (${b.branchName})`) };
  }
  return r;
}

export type BranchLite = { id: string; name: string };
export async function resolveBranch(db: DB, scope: Scope, text: string | undefined): Promise<Found<BranchLite>> {
  const rows = await db.select({ id: branches.id, name: branches.name }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true), isNull(branches.deletedAt))).orderBy(asc(branches.name));
  if (text && isUuid(text)) {
    const value = rows.find(b => b.id === text);
    return value ? {ok:true,value} : {ok:false,error:"That branch is outside your access."};
  }
  if (!text?.trim()) {
    if (rows.length === 1) return { ok: true, value: rows[0] };
    if (!rows.length) return { ok: false, error: "You have no branch." };
    return { clarify: true, question: "Which branch?", options: rows.map((b) => b.name) };
  }
  return pick(rows, text, (b) => b.name, (b) => b.name, "branch");
}

export type StudentLite = { id: string; name: string; branchId: string; branchName: string; className: string; phoneLast4: string };

/** Students of the caller's branches whose name matches. More than one match is a question, not a guess. */
export async function resolveStudent(db: DB, scope: Scope, text: string, opts: { batchId?: string; branchId?: string; userText?: string; includeInactive?: boolean } = {}): Promise<Found<StudentLite>> {
  const studentId = text.trim();
  if (isUuid(studentId)) {
    const s = await getStudent(db, scope, studentId);
    if (s && opts.batchId && !(await listEnrolments(db,scope,{studentId:s.id,batchId:opts.batchId,status:"active"})).length)
      return { ok:false,error:"Choose a student in this batch." };
    return s && (s.active || opts.includeInactive) && (!opts.branchId || opts.branchId === s.branchId)
      ? { ok: true, value: lite(s) } : { ok: false, error: "That student is outside your access." };
  }
  const q = tokens(text.split(" · ")[0]);
  const longest = [...q].sort((a, b) => b.length - a.length)[0] ?? text;
  const rows = await pages(cursor=>pageStudents(db,scope,{cursor,size:100,sort:"az",q:longest,batchId:opts.batchId,branchId:opts.branchId,includeInactive:opts.includeInactive}));
  const label = (s:typeof rows[number]) => [s.name,s.className,s.branchName,s.id.slice(-6)].filter(Boolean).join(" · ");
  const selected = rows.filter(s=>label(s)===text);
  if (selected.length===1) return {ok:true,value:lite(selected[0])};
  const r = pick(rows,text,label,s=>s.name,"student");
  if ("ok" in r && r.ok) {
    const rivals = rivalsOf(opts.userText, r.value.name, rows.map((x) => x.name));
    if (rivals.length) return { clarify: true, question: `Which student do you mean by "${text}"?`, options: [r.value, ...rows.filter((x) => rivals.includes(x.name))].slice(0, 6).map(label) };
    return { ok: true, value: lite(r.value) };
  }
  return r as Found<StudentLite>;
}
const lite = (s: { id: string; name: string; branchId: string; branchName: string; className: string; phone: string }): StudentLite => ({ id: s.id, name: s.name, branchId: s.branchId, branchName: s.branchName, className: s.className, phoneLast4: s.phone.slice(-4) });

/** Names typed by a teacher or receptionist, matched against that batch's roster for the day. */
export async function resolveRoster(db: DB, scope: Scope, batchId: string, date: string, names: string[], userText?: string) {
  const sheet = await getSheet(db, scope, batchId, date);
  const out: { typed: string; id: string; name: string; was: string }[] = [];
  const problems: Clarify[] = [];
  const missing: string[] = [];
  for (const n of names) {
    const r = pick(sheet.rows, n, (s) => s.name, (s) => s.name, "student");
    if ("clarify" in r) problems.push({ ...r, question: `Which student do you mean by "${n}" in ${sheet.batch.name}?` });
    else if (!r.ok) missing.push(n);
    else if (rivalsOf(userText, r.value.name, sheet.rows.map((x) => x.name)).length) {
      const rv = rivalsOf(userText, r.value.name, sheet.rows.map((x) => x.name));
      problems.push({ clarify: true, question: `Which student do you mean by "${n}" in ${sheet.batch.name}?`, options: [r.value.name, ...rv].slice(0, 6) });
    }
    else out.push({ typed: n, id: r.value.studentId, name: r.value.name, was: r.value.status });
  }
  return { sheet, found: out, problems, missing };
}
