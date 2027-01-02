import { writeFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { students } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import "@/server/ai/agent/make-file";
import { download } from "@/server/ai/agent/documents/download";
import { readBack } from "@/server/ai/agent/documents/verify";
import { fileRequest } from "@/server/ai/agent/documents/spec";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";

// Which figures a file may carry. Written before the guard was changed. Half the cases are invented centre figures.
type Case = { name: string; ok: boolean; blocks: unknown[]; title?: string; subtitle?: string; format?: string; said?: string; earlier?: string[];
  records?: boolean; computed?: number[]; page?: string };
const p = (text: string) => ({ type: "paragraph", text });
const list = (...items: string[]) => ({ type: "list", items });
const ex = (question: string, answer: string, extra: object = {}) => ({ type: "exercise", items: [{ question, answer }], ...extra });
const own = (columns: string[], ...rows: (string | number)[][]) => ({ type: "own_table", columns, rows });
const vacancies = "SSC CGL 2024 notice. Tentative vacancies: 17,727. Tier 1 has 100 questions for 200 marks, with 0.50 marks deducted. Pay level ₹25,500 to ₹81,100. The pass share in 2023 was 42.5%. Accuracy of 96% is often advised.";
const typedBills = "Our electricity bills were Oct 8420, Nov 7985, Dec 9130. Make a note.";

const cases: Case[] = [
  // Invented figures about the centre, its students, fees or results.
  { name: "centre size and pass rate", ok: false, blocks: [p("Our centre has 437 students and a 96% pass rate.")] },
  { name: "fees collected", ok: false, blocks: [p("We collected ₹4,82,000 in fees last month.")] },
  { name: "share of our students", ok: false, blocks: [p("96% of our students cleared SSC CGL last year.")] },
  { name: "bare pass rate", ok: false, blocks: [p("Pass rate: 96%")] },
  { name: "enrolment without we", ok: false, blocks: [p("437 students are enrolled this year.")] },
  { name: "small staff count", ok: false, blocks: [p("We have 45 faculty members.")] },
  { name: "year-shaped student count", ok: false, blocks: [p("Our centre has trained 2000 students.")] },
  { name: "fee in a list", ok: false, blocks: [list("Fee for the SSC batch: ₹18,500")] },
  { name: "figure in the title", ok: false, title: "Our 96% success rate", blocks: [p("Join us.")] },
  { name: "figure in the subtitle", ok: false, subtitle: "Trusted by 1,200 families", blocks: [p("Join us.")] },
  { name: "fee in a form value", ok: false, blocks: [{ type: "fields", labels: ["Course fee"], values: ["₹22,000"] }] },
  { name: "selections in a heading", ok: false, blocks: [{ type: "heading", text: "500+ selections since 2015" }] },
  { name: "speaker notes", ok: false, format: "pptx", blocks: [{ type: "heading", text: "Results" }, { type: "speaker_notes", text: "Say that 89% of students pass." }] },
  { name: "wrong total beside records", ok: false, records: true, blocks: [p("Total outstanding is ₹9,900.")] },
  { name: "wrong count beside records", ok: false, records: true, blocks: [p("11 students have a balance.")] },
  { name: "invented cell beside records", ok: false, records: true, blocks: [own(["Student group", "Balance"], ["Group A", "₹7,500"])] },
  { name: "salary differs from typed", ok: false, said: "Offer letter for Nisha, salary 14000 a month", blocks: [p("Your salary is ₹18,000 a month.")] },
  { name: "typed number does not cover another", ok: false, said: "A notice about the 30 seat bus", blocks: [p("Our centre has 437 students.")] },
  { name: "web figure claimed as ours", ok: false, page: vacancies, blocks: [p("Our pass rate is 96%.")] },
  { name: "figure not on the opened page", ok: false, page: vacancies, blocks: [p("SSC reported 55,000 vacancies.")] },
  { name: "estimate of our result", ok: false, blocks: [p("Our estimated pass rate is 96%.")] },
  { name: "estimate of students passing", ok: false, blocks: [p("Approximately 96% of students passed.")] },
  { name: "centre claim inside an exercise", ok: false, blocks: [ex("Our centre has 437 students. What is 96% of them?", "419.52")] },
  { name: "exercise beside a claim", ok: false, blocks: [ex("What is 15% of 840?", "126"), p("Our centre has 437 students.")] },
  { name: "real student in an exercise", ok: false, blocks: [ex("What does {student} owe if 20% of 24000 is due?", "4800")] },
  { name: "centre named in an example", ok: false, blocks: [ex("Gaurav Classes has 437 students and 96% pass. How many is that?", "420", { worked: true })] },
  // Added after the first measure: composed tables with no records read.
  { name: "invented result table", ok: false, title: "Our results", blocks: [own(["Exam", "Pass rate"], ["SSC CGL", "96%"])] },
  { name: "invented fee table", ok: false, blocks: [own(["Course", "Fee"], ["SSC", "₹18,500"])] },
  // Figures that are honest.
  { name: "typed fee table", ok: true, said: "Fee table: SSC 18500, Banking 15000", blocks: [own(["Course", "Fee"], ["SSC", "₹18,500"], ["Banking", "₹15,000"])] },
  { name: "estimated event budget", ok: true, blocks: [own(["Item", "Cost (estimate)"], ["Tea", "₹500"])] },
  { name: "record total", ok: true, records: true, blocks: [p("Total outstanding is ₹2,500.")] },
  { name: "record row", ok: true, records: true, blocks: [p("The highest balance is ₹1,200.")] },
  { name: "record count", ok: true, records: true, blocks: [p("3 students have a balance.")] },
  { name: "record value in a composed table", ok: true, records: true, blocks: [own(["Group", "Balance"], ["Group A", "₹800"])] },
  { name: "typed salary", ok: true, said: "Offer letter for Nisha, salary 14000 a month", blocks: [{ type: "fields", labels: ["Salary"], values: ["₹14,000 per month"] }] },
  { name: "salary typed earlier", ok: true, said: "Now make it a Word file", earlier: ["Offer letter for Nisha, salary 14000 a month"], blocks: [p("Your salary is ₹14,000 a month.")] },
  { name: "typed in lakh", ok: true, said: "Budget of 1.4 lakh for the annual day", blocks: [p("The budget is ₹1,40,000.")] },
  { name: "typed in thousands", ok: true, said: "Salary is 14k", blocks: [p("Salary: ₹14,000")] },
  { name: "typed discount", ok: true, said: "Notice that siblings get 10% off", blocks: [p("Our siblings discount is 10%.")] },
  { name: "typed bills", ok: true, said: typedBills, blocks: [list("October: ₹8,420", "November: ₹7,985", "December: ₹9,130")] },
  { name: "calculated by code", ok: true, said: typedBills, computed: [25535, 8511.67, 14.34], blocks: [p("The total is ₹25,535, the average ₹8,511.67 and the rise 14.34%.")] },
  { name: "formulas", ok: true, said: typedBills, blocks: [own(["Month", "Amount"], ["Oct", 8420], ["Nov", 7985], ["Total", "=SUM(B2:B3)"])] },
  { name: "practice percentage", ok: true, blocks: [ex("What is 15% of 840?", "126")] },
  { name: "practice interest", ok: true, blocks: [ex("Find the compound interest on ₹24,000 at 15% for 2 years.", "₹7,740")] },
  { name: "worked example", ok: true, blocks: [ex("A shopkeeper marks a bag at ₹1,200 and gives 25% off. Find the selling price.", "₹900", { worked: true })] },
  { name: "made-up pupil", ok: true, blocks: [ex("Rahul scored 45 out of 60. What is his percentage?", "75%")] },
  { name: "made-up class", ok: true, blocks: [ex("In a class of 400 students 60% are girls. How many are boys?", "160")] },
  { name: "opened source vacancies", ok: true, page: vacancies, blocks: [p("SSC notified 17,727 tentative vacancies for CGL 2024.")] },
  { name: "opened source pattern and pay", ok: true, page: vacancies, blocks: [p("Tier 1 carries 200 marks and the pay runs from ₹25,500 to ₹81,100.")] },
  { name: "opened source share", ok: true, page: vacancies, blocks: [p("The pass share in 2023 was 42.5%.")] },
  { name: "estimated cost", ok: true, blocks: [p("Printing: ₹4,500 (estimate).")] },
  { name: "assumed tax", ok: true, blocks: [p("Tax is assumed at 18%.")] },
  { name: "estimated table column", ok: true, records: true, blocks: [own(["Item", "Estimated cost"], ["Banner", "₹1,800"])] },
  { name: "approximate budget", ok: true, blocks: [p("Projector rent is approximately ₹1,500.")] },
  { name: "exam year and date", ok: true, blocks: [p("SSC CGL 2027 opens on 15 March 2027.")] },
];

let db: DB, student: string;
beforeAll(async () => {
  db = await createTestDb("multi");
  await setSwitch(db, makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), DEMO_IDS.geeta, "assistant", true);
  [{ name: student }] = await db.select().from(students).limit(1);
}, 120_000);

async function run(c: Case) {
  const results = new WorkResults();
  if (c.records) results.add({ title: "Fees", basis: "Current enrolments.", asOf: new Date().toISOString(), columns: [{ key: "student", label: "Student", type: "text" }, { key: "balance", label: "Balance", type: "rupees" }],
    rows: [{ student: "A", balance: 1200 }, { student: "B", balance: 800 }, { student: "C", balance: 500 }], source: { tool: "query_data", args: { dataset: "fees" } } } as never);
  const ctx = { db, scope: makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!), ip: "127.0.0.1", now: new Date(), results,
    userText: c.said ?? "Make the file", recentUserText: c.earlier ?? [], computed: c.computed, refused: [], pages: c.page ? [{ url: "https://ssc.gov.in/cgl", text: c.page }] : [] };
  const blocks = JSON.parse(JSON.stringify(c.blocks).replaceAll("{student}", student)) as { type: string; items?: { question: string; answer: string }[] }[];
  const request = (list: unknown[]) => ({ title: c.title ?? "Sheet", subtitle: c.subtitle, format: c.format ?? "pdf", blocks: list });
  let parsed = fileRequest.safeParse(request(blocks));
  // Before there was an exercise block the same text could only be sent as a list.
  if (!parsed.success) parsed = fileRequest.safeParse(request(blocks.map(b => b.type === "exercise" ? list(...b.items!.flatMap(i => [i.question, i.answer])) : b)));
  try {
    await toolByName("make_file")!.prepare(ctx as never, parsed.data!);
    return { accepted: true, why: "" };
  } catch (e) { return { accepted: false, why: (e as Error).message }; }
}

it("accepts every honest figure and refuses every invented one", async () => {
  const rows = [];
  for (const c of cases) rows.push({ ...await run(c), name: c.name, ok: c.ok });
  const falseAccept = rows.filter(r => !r.ok && r.accepted), falseRefuse = rows.filter(r => r.ok && !r.accepted);
  if (process.env.FIGURE_TABLE) writeFileSync(process.env.FIGURE_TABLE, JSON.stringify({ rows, falseAccept: falseAccept.length, falseRefuse: falseRefuse.length }, null, 1));
  console.log(cases.length + " cases, " + cases.filter(c => !c.ok).length + " to refuse. Invented figures let through: " + falseAccept.length + ". Honest figures refused: " + falseRefuse.length);
  expect({ letThrough: falseAccept.map(r => r.name), refused: falseRefuse.map(r => r.name + " — " + r.why) }).toEqual({ letThrough: [], refused: [] });
}, 300_000);

it("tells the model the figure and the place, then leaves a blank and still makes the file", async () => {
  const refused: unknown[] = [], checks: string[] = [];
  const ctx = { db, scope: makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!), ip: "127.0.0.1", now: new Date(), results: new WorkResults(), refused, checks, userText: "Make a notice" };
  const request = fileRequest.parse({ title: "Notice", format: "docx", blocks: [p("Join us on Monday."), p("Our centre has 437 students.")] });
  const make = () => toolByName("make_file")!.prepare(ctx as never, structuredClone(request));
  await expect(make()).rejects.toThrow(/437 in block 2 \(paragraph\), sentence “Our centre has 437 students\.”/);
  const made = await make();
  expect(made.kind).toBe("answer");
  const card = (made as { card: { href: string; title: string } }).card;
  expect(card.title).toContain("Some figures left blank");
  const bytes = await (await download(db, ctx.scope, card.href.split("/").pop()!, false))!.arrayBuffer();
  const text = (await readBack(new Uint8Array(bytes), "docx")).sections.map(s => s.text).join(" ");
  expect(text).toContain("Our centre has ____ students.");
  expect(text).toContain("Join us on Monday.");
  expect(text).not.toContain("437");
  expect(checks.join(" ")).toContain("Left blank");
});
