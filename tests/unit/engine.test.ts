import { beforeAll, describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { createTestDb, type DB } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { pilotAccounts } from "@/db/exam-config";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { runTurn } from "@/server/ai/agent/loop";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { refreshReport } from "@/server/ai/agent/reports";
import { attachment, parseAttachment, saveAttachment, notesPdf } from "@/server/ai/agent/files";
import { confirmPending } from "@/server/ai/agent/pending";
import { listTests } from "@/server/tests";
import type { AgentEvent } from "@/server/ai/agent/events";
import { canAccessPath } from "@/lib/permissions";

let db: DB;
let owner: Scope, desk: Scope, teacher: Scope, student: Scope, parent: Scope;
const ctx = (scope: Scope) => ({ db, scope, ip: "", now: new Date(), llm: scriptedLlm() });

beforeAll(async () => {
  db = await createTestDb(false);
  await seedExam(db);
  [owner, desk, teacher, student, parent] = await Promise.all(pilotAccounts.map(async a => makeScope((await loadAuthedUser(db, a.id))!)));
}, 180000);

describe("streaming assistant", () => {
  it("streams two reads across model calls and refreshes only authorised reports", async () => {
    const events: AgentEvent[] = [];
    const out = await runTurn(ctx(owner), "Show me this month's fees with a graph and who I should call", e => events.push(e));
    const card = out.cards.find(c => c.type === "chart");
    expect(card?.series[0].values.some(n => n > 0)).toBe(true);
    expect(out.cards.some(c => c.type === "result")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", outcome: "answer" });
    const steps = events.flatMap(e => e.type === "step" ? [e.step] : []);
    expect(steps.filter(s => s.status === "running")).toHaveLength(5);
    for (const s of steps) expect(steps.filter(x => x.id === s.id).map(x => x.status)).toEqual(["running", "done"]);
    expect(await refreshReport(ctx(owner), card!.source!)).toMatchObject({ series: card!.series });
    await expect(refreshReport(ctx(teacher), card!.source!)).rejects.toThrow();
    await expect(refreshReport(ctx(owner), { tool: "record_fee", args: {} })).rejects.toThrow();
    await expect(refreshReport(ctx(owner), { tool: "collections", args: { sql: "bad" } })).rejects.toThrow();
  });

  it("creates a checked draft in the teacher's batch and never publishes it", async () => {
    const events: AgentEvent[] = [];
    const r = await runTurn(ctx(teacher), "Make a 10 question percentage test for SSC CGL, medium, 15 minutes", e => events.push(e));
    const paper = r.cards.find(c => c.type === "paper");
    expect(paper?.minutes, r.text).toBe(15);
    expect(paper?.questions).toHaveLength(10);
    expect(paper?.questions.some(q => q.flagged)).toBe(true);
    expect((await listTests(db, teacher)).find(t => t.id === paper?.testId)?.phase).toBe("draft");
    expect(events.flatMap(e => e.type === "step" ? [e.step.agent] : [])).toEqual(expect.arrayContaining(["Paper setter", "Checker"]));
  });

  it("keeps family data and the practice timer behind their own gates", async () => {
    for (const scope of [student, parent]) {
      expect(canAccessPath(scope.role, "/assistant")).toBe(true);
      const r = await runTurn(ctx(scope), "How am I doing and what should I practise?");
      const card = r.cards.find(c => c.type === "report");
      expect(card?.title, r.text).toContain("Aditi");
      expect(await refreshReport(ctx(scope), card!.source!)).toMatchObject({ title: card!.title });
      await expect(refreshReport(ctx(scope), { tool: "my_progress", args: { studentId: crypto.randomUUID() } })).rejects.toThrow();
      await expect(refreshReport(ctx(scope), { tool: "centre_overview", args: {} })).rejects.toThrow();
      expect((await runTurn(ctx(scope), "List tests and record fee for another student")).cards.some(c => c.type === "paper" || c.type === "preview")).toBe(false);
    }
    const p = (await runTurn(ctx(student), "Make a practice test on my weak topics")).cards.find(c => c.type === "preview");
    expect(p?.tool).toBe("start_practice");
    expect((await confirmPending(db, parent, p!.actionId)).ok).toBe(false);
    expect(await confirmPending(db, student, p!.actionId)).toMatchObject({ ok: true, result: { link: { label: "Open practice" } } });
  });

  it("validates files and restricts retrieval to their uploader", async () => {
    const text = "Percentages and fractions. Divide by one hundred.";
    const bytes = zipSync({ "word/document.xml": strToU8("<w:document><w:p><w:t>" + text + "</w:t></w:p></w:document>") });
    expect((await parseAttachment(new File([new Uint8Array(bytes)], "unit.docx"))).text).toBe(text);
    expect((await parseAttachment(new File([new Uint8Array(await notesPdf("Revision", text))], "unit.pdf"))).text).toContain("Percentages");
    await expect(parseAttachment(new File(["fake"], "unit.pdf"))).rejects.toThrow();
    const saved = await saveAttachment(db, teacher, new File([text], "revision.txt"));
    expect((await attachment(db, teacher, saved.id)).text).toBe(text);
    await expect(attachment(db, owner, saved.id)).rejects.toThrow();
    await expect(runTurn({ ...ctx(desk), attachments: [saved.id] }, "Use this file")).rejects.toThrow();
  });
});
