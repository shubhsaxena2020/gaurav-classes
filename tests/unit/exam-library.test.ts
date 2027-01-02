import { afterEach, expect, it, vi } from "vitest";
import { createTestDb } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import "@/server/ai/agent/exam-tool";
import { toolByName } from "@/server/ai/agent/tools";
import { deadline, examFacts, library } from "@/server/ai/agent/exam-library";
import { todayIST } from "@/lib/money";
import { ibpsLeads, lastLook, newerNotices, sbiLeads, sources, upesscLeads, upssscLeads, watchExams } from "@/server/ai/agent/exam-library/watch";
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
    expect(v.quote.replace(v.value, "").replace(/[^\p{L}\p{N}]/gu, "").length).toBeGreaterThan(2);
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
  const from = { ...sources, ssc: none, si: none, upsssc: none, upessc: none, ibps: none, sbi: none, constable: async () => [newer, old, other] };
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

it("says a last date that has passed or is within seven days, from the date in India", () => {
  const last = { field: "application_dates" as const, label: "Last date of online application", value: "10-01-2027" };
  expect(deadline(last, "2027-01-02")).toBeUndefined();
  expect(deadline(last, "2027-01-03")).toBe("Closes in 7 days");
  expect(deadline(last, "2027-01-10")).toBe("Closes today");
  expect(deadline(last, "2027-01-11")).toBe("This date has passed");
  expect(deadline({ ...last, label: "Online applications", value: "09.06.2025 to 04.01.2027" }, "2027-01-03")).toBe("Closes in 1 day");
  expect(deadline({ ...last, label: "Online application opens", value: "11-12-2026" }, "2027-01-02")).toBeUndefined();
  expect(deadline({ ...last, field: "exam_dates" }, "2027-02-01")).toBeUndefined();
});

it("shows the teacher when the daily look failed and when the list was last read", async () => {
  const { db, ctx } = await context();
  const none = async () => [];
  const row = async () => [{ url: "https://www.uppbpb.gov.in/x.pdf", title: "x", date: "2020-01-01" }];
  const from = { ...sources, ssc: none, si: none, upsssc: none, upessc: none, ibps: none, sbi: none, constable: row };
  await watchExams(db, from);
  expect(await lastLook(db, "up-police-constable")).toEqual({ looked: todayIST() });
  await watchExams(db, { ...from, constable: async () => { throw Error("certificate refused"); } });
  expect(await lastLook(db, "up-police-constable")).toEqual({ looked: todayIST(), failed: todayIST() });
  const reply = await ask(ctx, { exam: "up-police-constable", fields: ["physical"] }) as unknown as Record<string, string>;
  expect(reply.officialListCheckFailing).toContain("failed");
  expect(reply.instruction).toContain("the daily look at the official list failed");
  await watchExams(db, from);
  expect(await lastLook(db, "up-police-constable")).toEqual({ looked: todayIST() });
});

it("dates the IBPS list from its titles and the SBI list from its upload moment", () => {
  expect(ibpsLeads('<a href="https://www.ibps.in/wp-content/uploads/n.pdf">01 Jul 26 &nbsp; Notification for CRP- PO/MTs-XVI</a><a href="/x">Home</a>'))
    .toEqual([{ title: "Notification for CRP- PO/MTs-XVI", url: "https://www.ibps.in/wp-content/uploads/n.pdf", date: "2026-07-01" }]);
  expect(sbiLeads('<div data-type-role="JUNIOR ASSOCIATES" x><a href="/documents/1/a.pdf/u?t=1798457696701">RESULT</a><a href="https://ibpsreg.ibps.in/x">Apply</a></div>'))
    .toEqual([{ title: "JUNIOR ASSOCIATES: RESULT", url: "https://sbi.bank.in/documents/1/a.pdf/u?t=1798457696701", date: "2026-12-28" }]);
});
