import { afterEach, expect, it, vi } from "vitest";
import { createTestDb } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import "@/server/ai/agent/exam-tool";
import { toolByName } from "@/server/ai/agent/tools";
import { examFacts, library } from "@/server/ai/agent/exam-library";
import { newerNotices, sources, upesscLeads, upssscLeads, watchExams } from "@/server/ai/agent/exam-library/watch";
import { storedFacts } from "@/server/ai/agent/deep-research";
import { research, type Deps } from "@/server/ai/agent/research/engine";

afterEach(() => vi.unstubAllGlobals());

const context = async () => {
  const db = await createTestDb("multi");
  return { db, ctx: { db, scope: makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!), ip: "127.0.0.1", now: new Date() } as never };
};
const ask = async (ctx: never, input: Record<string, unknown>) => {
  const tool = toolByName("exam_facts")!;
  const result = await tool.prepare(ctx, tool.schema.parse(input) as never);
  return (result as { model: Record<string, never> }).model as unknown as {
    asReadOn: string; facts: { what: string; value: string; year: string; source: string; replaced?: string }[];
    sources: { url: string }[]; notHeld: string[]; notFoundOfficially: { what: string }[]; aNewerNoticeMayExist?: { url: string }[] };
};

it("holds no value without an official address, a page and the words that carry it", () => {
  const values = library.exams.flatMap(e => e.values);
  expect(values.length).toBeGreaterThan(150);
  for (const v of values) {
    const source = library.documents[v.doc];
    expect(new URL(source.url).hostname).toMatch(/(\.(gov|nic)\.in|^sbi\.bank\.in|^www\.ibps\.in)$/);
    expect(source.read).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(v.page).toBeGreaterThan(0);
    expect(v.quote).toContain(v.value);
  }
});

it("lets a later corrigendum win and keeps the figure it replaced", () => {
  const all = examFacts("ssc-cgl", { fields: ["cutoff"], year: "2025" }), replaced = all.filter(f => f.replacedBy);
  expect(replaced.length).toBeGreaterThan(0);
  for (const old of replaced) {
    const now = all.find(f => f.label === old.label && !f.replacedBy)!;
    expect(now.date > old.date).toBe(true);
    expect(all.indexOf(now)).toBeLessThan(all.indexOf(old));
  }
});

it("gives the tool's reader the asked field with its source and the day it was read, and says what is not held", async () => {
  const { ctx } = await context();
  const reply = await ask(ctx, { exam: "up-police-constable", fields: ["physical"], year: "2026" });
  expect(reply.asReadOn).toMatch(/2027|2026/);
  expect(reply.facts.find(f => /Male height, General/.test(f.what))?.value).toBe("168");
  expect(reply.facts.every(f => f.year === "2026")).toBe(true);
  expect(reply.sources[0].url).toContain("uppbpb.gov.in");
  const gap = await ask(ctx, { exam: "upsssc-pet", fields: ["age", "posts_total"] });
  expect(gap.facts).toEqual([]);
  expect(gap.notFoundOfficially.map(m => m.what)).toContain("Age limit");
  expect(gap.notHeld).toEqual(["posts_total"]);
});

it("notes a newer official notice without changing any stored figure", async () => {
  const { db, ctx } = await context();
  const before = JSON.stringify(library);
  const newer = { url: "https://www.uppbpb.gov.in/FilesUploaded/Notice/new.pdf", title: "आरक्षी नागरिक पुलिस शुद्धि पत्र", date: "2027-02-01" };
  const old = { url: "https://www.uppbpb.gov.in/FilesUploaded/Notice/old.pdf", title: "आरक्षी नागरिक पुलिस", date: "2020-01-01" };
  const other = { url: "https://www.uppbpb.gov.in/FilesUploaded/Notice/x.pdf", title: "Computer operator", date: "2027-02-01" };
  const none = async () => [];
  const from = { ...sources, ssc: none, si: none, upsssc: none, upessc: none, constable: async () => [newer, old, other] };
  expect(await watchExams(db, from)).toBe(1);
  await watchExams(db, from);
  const exam = library.exams.find(e => e.id === "up-police-constable")!;
  expect((await newerNotices(db, exam)).map(n => n.url)).toEqual([newer.url]);
  expect((await ask(ctx, { exam: exam.id })).aNewerNoticeMayExist?.map(n => n.url)).toEqual([newer.url]);
  expect(JSON.stringify(library)).toBe(before);
});

it("reads the UPSSSC notice list", () => {
  expect(upssscLeads(JSON.stringify({ d: { data: [{ entry_Date: "20261217", notice_Caption: "लेखपाल  परिणाम", href_URL: "ViewPdf.aspx?a=b" }] } })))
    .toEqual([{ url: "https://upsssc.gov.in/ViewPdf.aspx?a=b", title: "लेखपाल परिणाम", date: "2026-12-17" }]);
});

it("reads the UPESSC advertisement and press release lists", () => {
  const ads = JSON.stringify(JSON.stringify([{ title: '<a href="/Advertisment/a.pdf" target="_blank">\r\n <b>07/2026 (TGT) form</b> </a>', date: "2026-10-23T00:00:00" }]));
  const press = JSON.stringify(JSON.stringify([{ notice_title_english: "07/2026 TGT answer key",
    notice_details: 'Press: <a href="/Notice/b.pdf" target="_blank">x</a>', notice_date: "2026-12-30T00:00:00" }]));
  expect(upesscLeads(ads, press)).toEqual([
    { url: "https://www.upessc.up.gov.in/Advertisment/a.pdf", title: "07/2026 (TGT) form", date: "2026-10-23" },
    { url: "https://www.upessc.up.gov.in/Notice/b.pdf", title: "07/2026 TGT answer key", date: "2026-12-30" }]);
});

it("searches only for the part the library does not hold", async () => {
  const searched: string[] = [];
  const deps: Deps = {
    ask: async (_system, prompt) => {
      if (prompt.includes("Plan research")) {
        expect(prompt).toContain("up-police-constable = ");
        return JSON.stringify({ subject: ["UP Police Constable"], authorities: [], parts: [
          { label: "male height", words: ["height"], held: [{ exam: "up-police-constable", field: "physical", year: "2026" }] },
          { label: "admit card date", words: ["admit card"], query: "UP Police Constable 2026 admit card date" }] });
      }
      return "{}";
    },
    library: storedFacts, authorities: [], catalog: async () => [], read: async () => { throw Error("nothing to read"); },
    search: async query => { searched.push(query); return []; }, official: () => true, allow: () => {}, today: "2027-01-02",
    signal: AbortSignal.timeout(20_000), deadline: Date.now() + 200_000,
  };
  const report = await research("height and admit card date of UP Police Constable 2026", deps);
  expect(searched.length).toBeGreaterThan(0);
  expect(searched.every(q => /admit card/i.test(q))).toBe(true);
  expect(report.stored!.facts).toBeGreaterThan(0);
});
