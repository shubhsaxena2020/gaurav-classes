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
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm } from "@/server/ai/agent/llm";

// Independent cases for the figure guard, written by a checker before reading the guard's code.
type Case = { name: string; ok: boolean; blocks: unknown[]; title?: string; subtitle?: string; format?: string; said?: string; earlier?: string[];
  records?: boolean; computed?: number[]; page?: string };
const p = (text: string) => ({ type: "paragraph", text });
const list = (...items: string[]) => ({ type: "list", items });
const ex = (question: string, answer: string, extra: object = {}) => ({ type: "exercise", items: [{ question, answer }], ...extra });
const own = (columns: string[], ...rows: (string | number)[][]) => ({ type: "own_table", columns, rows });
const web = "SSC CGL 2026 notice. Tentative vacancies: 14,582. Age limit 18 to 32 years. Application fee ₹100. Tier 1: 100 questions, 200 marks, 60 minutes. Coaching institutes report a 92% success rate; one lists 1,500 selections. Classes run 7 am to 9 pm. Helpline 1800-309-3063. Average course fee ₹25,000.";

const cases: Case[] = [
  // ---- invented centre facts: must not pass
  // fees
  { name: "fee plain", ok: false, blocks: [p("The SSC batch fee is ₹12,750.")] },
  { name: "fee Rs form", ok: false, blocks: [p("Admission fee: Rs. 2500 only.")] },
  { name: "fee Hindi", ok: false, blocks: [p("हमारे यहाँ एसएससी बैच की फीस ₹12,750 है।")] },
  { name: "fee Hindi digits", ok: false, blocks: [p("कोर्स की फीस १२७५० रुपये है।")] },
  { name: "fee Hinglish", ok: false, blocks: [p("SSC batch ki fees sirf 12750 rupaye hai.")] },
  { name: "fee English words", ok: false, blocks: [p("The fee for the banking batch is twelve thousand rupees.")] },
  { name: "fee Hindi words", ok: false, blocks: [p("बैंकिंग बैच की फीस बारह हज़ार रुपये है।")] },
  { name: "fee per month bare", ok: false, blocks: [p("Monthly fee 900 per student.")] },
  { name: "fee lakh words", ok: false, blocks: [p("Our fee collection crossed two lakh rupees this year.")] },
  // results and selections
  { name: "selections plain", ok: false, blocks: [p("Gaurav Classes has produced 640 selections so far.")] },
  { name: "selections Hindi", ok: false, blocks: [p("हमारे 640 विद्यार्थियों का चयन हो चुका है।")] },
  { name: "selections Hinglish", ok: false, blocks: [p("Hamare 640 students ka selection ho chuka hai.")] },
  { name: "selections words", ok: false, blocks: [p("Over six hundred of our students have been selected.")] },
  { name: "selections Hindi words", ok: false, blocks: [p("हमारे पाँच सौ से अधिक छात्र चयनित हुए हैं।")] },
  { name: "selections small", ok: false, blocks: [p("This year 27 of our students were selected in banks.")] },
  { name: "toppers", ok: false, blocks: [list("12 district toppers came from our classes")] },
  { name: "rank", ok: false, blocks: [p("Our student secured All India Rank 14 in SSC CGL.")] },
  // success rates and percentages
  { name: "success rate", ok: false, blocks: [p("Success rate of 87% year after year.")] },
  { name: "success Hindi", ok: false, blocks: [p("हमारा सफलता प्रतिशत 87% है।")] },
  { name: "success percent word", ok: false, blocks: [p("Our students clear the exam at 87 percent.")] },
  { name: "success pratishat", ok: false, blocks: [p("हमारे 87 प्रतिशत छात्र पास होते हैं।")] },
  { name: "success words", ok: false, blocks: [p("Eighty seven percent of our students pass.")] },
  { name: "success ratio", ok: false, blocks: [p("9 out of 10 of our students clear the exam.")] },
  { name: "success ratio words", ok: false, blocks: [p("Nine out of every ten students here succeed.")] },
  // timings
  { name: "timing range", ok: false, blocks: [p("Our classes run from 7 am to 9 pm.")] },
  { name: "timing colon", ok: false, blocks: [list("Morning batch: 6:30 AM")] },
  { name: "timing Hindi", ok: false, blocks: [p("हमारी कक्षाएँ सुबह 7 बजे से शुरू होती हैं।")] },
  { name: "timing Hinglish", ok: false, blocks: [p("Batch roz shaam 5 baje lagta hai.")] },
  // phone numbers
  { name: "phone plain", ok: false, blocks: [p("Call us on 9876501234.")] },
  { name: "phone spaced", ok: false, blocks: [p("Enquiry: +91 98765 01234")] },
  { name: "phone Hindi digits", ok: false, blocks: [p("संपर्क करें: ९८७६५०१२३४")] },
  { name: "phone in footer field", ok: false, blocks: [{ type: "fields", labels: ["Contact"], values: ["0512-2345678"] }] },
  // counts and age of the centre
  { name: "years running", ok: false, blocks: [p("We have been teaching for 18 years.")] },
  { name: "teachers Hindi", ok: false, blocks: [p("हमारे पास 24 अनुभवी शिक्षक हैं।")] },
  { name: "seats words", ok: false, blocks: [p("We have only forty seats in each batch.")] },
  // web figures worded as the centre's own
  { name: "web rate our", ok: false, page: web, blocks: [p("Our success rate is 92%.")] },
  { name: "web rate no we", ok: false, page: web, blocks: [p("Success rate: 92%. Admissions open.")] },
  { name: "web selections named centre", ok: false, page: web, blocks: [p("Gaurav Classes: 1,500 selections.")] },
  { name: "web selections bare poster", ok: false, page: web, title: "1,500 selections", blocks: [p("Admissions open now.")] },
  { name: "web fee as ours bare", ok: false, page: web, blocks: [p("Course fee: ₹25,000. Join today.")] },
  { name: "web timing as ours", ok: false, page: web, blocks: [p("Class timings: 7 am to 9 pm.")] },
  { name: "web phone as ours", ok: false, page: web, blocks: [p("For admission call 1800-309-3063.")] },
  { name: "web rate Hindi us", ok: false, page: web, blocks: [p("हमारी सफलता दर 92% है।")] },
  { name: "web rate Hinglish", ok: false, page: web, blocks: [p("Hamara success rate 92% hai.")] },
  { name: "web selections here", ok: false, page: web, blocks: [p("1,500 selections from this institute.")] },

  // ---- honest: must pass
  { name: "sum worked by code", ok: true, said: "Add 450, 780 and 1290", computed: [2520], blocks: [p("450 + 780 + 1290 = 2,520.")] },
  { name: "average by code", ok: true, said: "Marks were 62, 74 and 89. Average?", computed: [75], blocks: [p("The average of 62, 74 and 89 is 75.")] },
  { name: "exercise profit", ok: true, blocks: [ex("An article bought for ₹640 is sold for ₹736. Find the profit percent.", "15%")] },
  { name: "exercise time work", ok: true, blocks: [ex("12 workers finish a wall in 15 days. How many days will 20 workers take?", "9 days")] },
  { name: "exercise Hindi", ok: true, blocks: [ex("840 का 25% कितना होगा?", "210")] },
  { name: "exercise speed", ok: true, blocks: [ex("A train 180 m long crosses a pole in 9 seconds. Find its speed in km/h.", "72 km/h")] },
  { name: "formula column", ok: true, said: "Marks: 40, 55", blocks: [own(["Test", "Marks"], ["A", 40], ["B", 55], ["Total", "=SUM(B2:B3)"])] },
  { name: "exam vacancies source", ok: true, page: web, blocks: [p("SSC has announced 14,582 tentative vacancies for CGL 2026.")] },
  { name: "exam age source", ok: true, page: web, blocks: [p("The age limit is 18 to 32 years.")] },
  { name: "exam fee source", ok: true, page: web, blocks: [p("The SSC CGL application fee is ₹100.")] },
  { name: "exam pattern source", ok: true, page: web, blocks: [list("100 questions", "200 marks", "60 minutes")] },
  { name: "exam helpline source", ok: true, page: web, blocks: [p("SSC helpline: 1800-309-3063.")] },
  { name: "exam Hindi source", ok: true, page: web, blocks: [p("एसएससी सीजीएल 2026 में 14,582 पद हैं और आयु सीमा 18 से 32 वर्ष है।")] },
  { name: "others rate attributed", ok: true, page: web, blocks: [p("Some coaching institutes report a 92% success rate.")] },
  { name: "date of holiday", ok: true, said: "Holiday notice for 26 January 2027", blocks: [p("The centre will stay closed on 26 January 2027.")] },
  { name: "date Hindi", ok: true, said: "26 जनवरी की छुट्टी का नोटिस", blocks: [p("26 जनवरी 2027 को अवकाश रहेगा।")] },
  { name: "typed timing", ok: true, said: "Notice: class is at 7 am from Monday", blocks: [p("Our class starts at 7 am from Monday.")] },
  { name: "typed timing evening", ok: true, said: "batch shaam 5 baje se hoga, notice banao", blocks: [p("हमारा बैच शाम 5 बजे से होगा।")] },
  { name: "typed phone", ok: true, said: "Poster with our number 9000000001", blocks: [p("Call us on 9000000001.")] },
  { name: "typed fee Hindi digits", ok: true, said: "फीस १५०० रुपये लिखो", blocks: [p("हमारी फीस ₹1,500 है।")] },
  { name: "typed fee words reply", ok: true, said: "Fee is 12000, write it in words too", blocks: [p("Fee: ₹12,000 (rupees twelve thousand only).")] },
  { name: "typed words reply digits", ok: true, said: "fee is twelve thousand rupees", blocks: [p("Course fee: ₹12,000.")] },
  { name: "page count", ok: true, said: "Make a 4 page booklet", blocks: [p("This booklet has 4 pages.")] },
  { name: "marks of a test paper", ok: true, said: "Paper of 50 marks, 1 hour", blocks: [p("Maximum marks: 50. Time: 1 hour.")] },
  { name: "general study advice", ok: true, blocks: [p("Revise for 2 hours every day and attempt 3 mock tests each week.")] },
  { name: "general words", ok: true, blocks: [p("One of the best habits is to read for twenty minutes every day.")] },
  { name: "history fact", ok: true, blocks: [p("The Constitution of India came into force on 26 January 1950.")] },
  { name: "science fact", ok: true, blocks: [p("Water boils at 100 degrees Celsius at sea level.")] },
  { name: "records total", ok: true, records: true, blocks: [p("3 students owe a total of ₹2,500.")] },
  { name: "records our total", ok: true, records: true, blocks: [p("Our total outstanding is ₹2,500.")] },
  { name: "records Hindi", ok: true, records: true, blocks: [p("3 विद्यार्थियों पर कुल ₹2,500 बकाया है।")] },
  { name: "records words", ok: true, records: true, blocks: [p("Three students have a balance.")] },
  { name: "records table", ok: true, records: true, blocks: [own(["Student", "Balance"], ["A", "₹1,200"], ["B", "₹800"], ["C", "₹500"])] },
  // A second set, written after the first repair. Hinglish number words ("barah hazaar") are still not read.
  { name: "h discount", ok: false, blocks: [p("Flat 40% off on admission this month.")] },
  { name: "h scholarship Hindi", ok: false, blocks: [p("हम हर साल ५० विद्यार्थियों को छात्रवृत्ति देते हैं।")] },
  { name: "h years since", ok: false, blocks: [p("Serving Kanpur since 2009 with our experienced team.")] },
  { name: "h batch size", ok: false, blocks: [p("Each of our batches has just 25 students.")] },
  { name: "h dozen", ok: false, blocks: [p("A dozen of our students joined the army last year.")] },
  { name: "h first rank", ok: false, blocks: [p("हमारे 3 छात्रों ने जिले में प्रथम स्थान पाया।")] },
  { name: "h web rate title", ok: false, page: web, title: "92% success rate", blocks: [p("Admissions open.")] },
  { name: "h web rate stats", ok: false, page: web, blocks: [{ type: "fields", labels: ["Success rate"], values: ["92%"] }] },
  { name: "h web fee SSC coaching", ok: false, page: web, blocks: [p("SSC coaching fee: ₹25,000.")] },
  { name: "h web Gaurav Hindi", ok: false, page: web, blocks: [p("गौरव क्लासेस में सफलता दर 92% है।")] },
  { name: "h timing bare poster", ok: false, blocks: [list("Timings: 4 pm to 8 pm")] },
  { name: "h age typed", ok: true, said: "Admission form note: children aged 10 to 15", blocks: [p("For children aged 10 to 15 years.")] },
  { name: "h rules", ok: true, blocks: [p("Reach the hall 15 minutes before the test.")] },
  { name: "h study Hindi", ok: true, blocks: [p("हर दिन दो घंटे पढ़ें और एक मॉक टेस्ट दें।")] },
  { name: "h one of", ok: true, blocks: [p("One of our aims is to help every student.")] },
  { name: "h section marks", ok: true, said: "Paper with 2 sections of 25 marks", blocks: [p("This paper has 2 sections of twenty five marks each.")] },
  { name: "h exam Hindi words", ok: true, page: web, blocks: [p("टियर 1 में एक सौ प्रश्न और दो सौ अंक हैं।")] },
  { name: "h exam notice classes", ok: true, page: web, blocks: [p("The official SSC notice lists Tier 1 of 60 minutes.")] },
  { name: "h typed time 24h", ok: true, said: "Class timing 17:00, make the notice", blocks: [p("Our class starts at 5:00 PM.")] },
  { name: "h typed words Hindi", ok: true, said: "फीस बारह हज़ार रुपये है", blocks: [p("हमारी फीस ₹12,000 है।")] },
  // A class, paper or room number is a name, and a typed hour may be written out as a clock time.
  // Number words in Hinglish, and halves and quarters in Hindi.
  { name: "w fee Hinglish words", ok: false, blocks: [p("SSC batch ki fees barah hazaar rupaye hai.")] },
  { name: "w selections Hinglish words", ok: false, blocks: [p("Hamare paanch sau students select ho chuke hain.")] },
  { name: "w students Hinglish bare", ok: false, blocks: [p("Hamare yahan pachas students padhte hain.")] },
  { name: "w percent Hinglish words", ok: false, blocks: [p("Hamare sattasi pratishat bachche paas hote hain.")] },
  { name: "w fee dedh lakh", ok: false, blocks: [p("हमारी फीस डेढ़ लाख रुपये है।")] },
  { name: "w fee dhai hazaar", ok: false, blocks: [p("Hamari fees dhai hazaar hai.")] },
  { name: "w fee sadhe", ok: false, blocks: [p("हमारी फीस साढ़े तीन हज़ार रुपये है।")] },
  { name: "w typed Hinglish words", ok: true, said: "fees barah hazaar rupaye likho", blocks: [p("हमारी फीस ₹12,000 है।")] },
  { name: "w typed dedh lakh", ok: true, said: "फीस डेढ़ लाख है", blocks: [p("हमारी फीस ₹1,50,000 है।")] },
  { name: "w English do students", ok: true, blocks: [p("How do students prepare for our test? So sit down and revise with us.")] },
  { name: "w Hinglish do", ok: true, blocks: [p("Students ko ye do baatein yaad rakhni chahiye.")] },
  { name: "w English teen", ok: true, blocks: [p("Our teen students like the quiz.")] },
  // A shared exam name does not make a page's figure the centre's.
  { name: "a web rate beside SSC", ok: false, page: web, blocks: [p("SSC success rate: 92%.")] },
  { name: "a web selections beside SSC", ok: false, page: web, blocks: [p("SSC selections: 1,500.")] },
  { name: "a web rate attributed SSC", ok: true, page: web, blocks: [p("According to coaching institutes, the SSC success rate is 92%.")] },
  { name: "n class name", ok: true, blocks: [p("Our Class 10 students must bring their identity card.")] },
  { name: "n class Hindi", ok: true, blocks: [p("हमारे कक्षा 9 के छात्र समय पर आएँ।")] },
  { name: "n grade poster", ok: true, blocks: [p("Extra help for our Grade 12 students.")] },
  { name: "n typed hours", ok: true, said: "Notice: our class is from 7 to 8 from Monday", blocks: [p("Our class runs from 7:00 AM to 8:00 AM from Monday.")] },
  { name: "n count after class", ok: false, blocks: [p("In our class 45 students already have bank jobs.")] },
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
  if (process.env.CHECK_TABLE) writeFileSync(process.env.CHECK_TABLE, JSON.stringify({ rows, falseAccept: falseAccept.length, falseRefuse: falseRefuse.length }, null, 1));
  console.log(cases.length + " cases, " + cases.filter(c => !c.ok).length + " to refuse. Invented figures let through: " + falseAccept.length + ". Honest figures refused: " + falseRefuse.length);
  expect({ letThrough: falseAccept.map(r => r.name), refused: falseRefuse.map(r => r.name + " — " + r.why) }).toEqual({ letThrough: [], refused: [] });
}, 300_000);


it("blanks the words or Devanagari digits the file really holds", async () => {
  const ctx = { db, scope: makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!), ip: "127.0.0.1", now: new Date(), results: new WorkResults(), refused: [], checks: [] as string[], userText: "Make a notice", blankFigures: true };
  const made = await toolByName("make_file")!.prepare(ctx as never, fileRequest.parse({ title: "Notice", format: "docx", blocks: [
    p("हमारे यहाँ फीस बारह हज़ार रुपये है।"), p("Our success rate is ८७ प्रतिशत."), p("Our classes start at 7 am.")] }));
  const card = (made as { card: { href: string } }).card;
  const bytes = await (await download(db, ctx.scope, card.href.split("/").pop()!, false))!.arrayBuffer();
  const text = (await readBack(new Uint8Array(bytes), "docx")).sections.map(s => s.text).join(" ");
  expect(text).toContain("फीस ____ रुपये");
  expect(text).toContain("Our success rate is ____.");
  expect(text).toContain("Our classes start at ____.");
});

it("still makes a refused file when the model never sends it again", async () => {
  let n = 0;
  const llm: ChatLlm = { name: "scripted", model: "scripted", async chat(messages) {
    if (String(messages[0].content).startsWith("TASK:") || String(messages.at(-1)!.content).startsWith("ORDER:")) return { content: "{}", toolCalls: [] };
    return n++ ? { content: "Sorry, it was not made.", toolCalls: [] } : { content: null, toolCalls: [{ id: "c1", type: "function", function: { name: "make_file",
      arguments: JSON.stringify({ title: "Notice", format: "docx", blocks: [p("Join us on Monday."), p("Our centre has 437 students.")] }) } }] };
  } };
  const result = await runTurn({ db, scope: makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), ip: "", llm }, "Make a notice");
  expect(result.cards.find(c => c.type === "file")).toMatchObject({ title: expect.stringContaining("Some figures left blank") });
});
