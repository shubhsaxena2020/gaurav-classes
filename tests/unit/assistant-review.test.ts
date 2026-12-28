import { expect, it } from "vitest";
import { checkedAnswer, checkNumbers, cleanLinks, recordClaim, webAnswer } from "@/server/ai/agent/answer";
import { displayDates } from "@/server/ai/agent/display-text";

import { nextSteps, chooseStep } from "@/server/ai/agent/next-steps";
import { rivalsOf } from "@/server/ai/agent/resolve";
import type { Scope } from "@/server/scope";
import type { WorkResult } from "@/server/ai/agent/work";
import { indianMoney, numericColumns } from "@/server/ai/agent/evidence";
import { WorkResults } from "@/server/ai/agent/work";
import { grid, resolveSpec } from "@/server/ai/agent/documents/spec";

it("renders dates in messages without changing a source URL", () => {
  expect(displayDates("Closed 2027-01-08. https://example.org/2027-01-08")).toBe("Closed 8 January 2027. https://example.org/2027-01-08");
});

it("formats a letter without changing structured record dates", async () => {
  const doc = await resolveSpec({ format: "docx", title: "Letter", blocks: [{ type: "paragraph", text: "Return on 2027-01-11." }] },
    new WorkResults(), new Date(), async () => { throw Error("unexpected paper"); });
  expect(doc.blocks[0]).toEqual({ type: "paragraph", text: "Return on 11 January 2027." });
});

it("omits database keys from exports but keeps distinct student counts", () => {
  const columns = ["id", "test_id", "count_distinct_student_id"].map((key, i) =>
    ({ key, label: key, type: i === 2 ? "number" as const : "text" as const }));
  const report = grid({ ref: "R1", title: "Results", basis: "", asOf: "", source: { tool: "query_data", args: {} },
    columns, rows: [{ id: "hidden", test_id: "hidden", count_distinct_student_id: 14 }] });
  expect(report.rows).toEqual([[14]]);
  expect(report.columns).toEqual([columns[2]]);
});

it("checks roster counts, signed-in classes, stated amounts and attendance components", () => {
  const rows = [
    { student: "Neel Singh", student_id: "x", due: 300, batch: "Day", present: 13, late: 3, absent: 2 },
    { student: "Neel Singh", student_id: "x", due: 100, batch: "Evening", present: 12, late: 0, absent: 4 },
  ];
  const columns = Object.keys(rows[0]).map(key => ({ key, label: key,
    type: key === "due" ? "rupees" as const : ["present","late","absent"].includes(key) ? "number" as const : "text" as const }));
  const table = { columns, rows };
  for (const text of ["1 student is overdue.", "Day attendance is 88.9%.", "Neel Singh paid ₹800 in cash.",
    "You teach 2 batches. Day and Evening."])
    expect(checkNumbers(text, "", [table], "Neel Singh gave me 800 in cash").unknown, text).toEqual([]);
  expect(checkNumbers("Neel Singh paid ₹801.", "", [table], "Neel Singh gave me 800").unknown).toEqual(["₹801"]);
  expect(checkNumbers("You teach 3 classes.", "", [{ columns: [{ key: "batches", label: "Batches", type: "text" }],
    rows: [{ batches: "North, South, West" }] }]).unknown).toEqual([]);
});

it("checks a named row, totals, shares and headcounts against typed records", () => {
  const rows = [{ student: "Sana Patel", paid: 1800, due: 400, held: 26, attended: 16 },
    { student: "Sam Roy", paid: 500, due: 900, held: 23, attended: 22 }];
  const columns = Object.keys(rows[0]).map(key => ({ key, label: key,
    type: key === "student" ? "text" as const : ["paid","due"].includes(key) ? "rupees" as const : "number" as const }));
  const tables = [{ columns, rows }];
  expect(checkNumbers("Sana Patel paid ₹1,800 and Sam Roy paid ₹1,800, a gap of ₹0.", "",
    [{ columns, rows: rows.map(row => ({ ...row, paid: 1800 })) }]).unknown).toEqual([]);
  for (const text of ["Sana Patel owes ₹400.", "Sana Patel’s full fee is ₹2,200.", "Sana Patel’s attendance is 61.5%.",
    "Total due ₹1,300.", "Collected ₹2,300 of ₹3,600, which is 63.9%.", "There are 2 students in this list.",
    "Sana Patel paid ₹1,800 and Sam Roy paid ₹500, a gap of ₹1,300."])
    expect(checkNumbers(text, "", tables).unknown, text).toEqual([]);
  for (const text of ["Sana Patel owes ₹900.", "Sam Roy owes ₹500.", "Sam Roy’s attendance is 61.5%.",
    "There are 16 students.", "The total due is ₹900.", "Collected ₹8,000."])
    expect(checkNumbers(text, JSON.stringify(rows), tables).unknown, text).toHaveLength(1);
});

it("does not combine unrelated records or round money and headcounts", () => {
  for (const answer of ["Attendance 72.6%", "Received ₹428", "There are 428 students."])
    expect(checkNumbers(answer, "180 ; 248").unknown).toHaveLength(1);
  expect(checkNumbers("Paid ₹123 and 123 students", "123.4").unknown).toHaveLength(2);
  expect(checkNumbers("180 of 248 attended (72.6%).", "180 ; 248").unknown).toEqual([]);
  expect(checkNumbers("Attendance 72.6%", '{"present":180,"held":248}').unknown).toEqual([]);
});

it("checks dates and vacancies in context, without repeating warnings", () => {
  const page = { url: "https://example.org/jobs", text: "Published 15 January. Last date 22 January. Posts available: 250." };
  const reply = webAnswer("Last date 15 January.\n15 vacancies.\nLast date 22 January.", [page]);
  expect(reply).not.toMatch(/15|couldn.t verify/);
  expect(reply).toContain("22 January");
  expect(reply).toContain(page.url);
});

it("resolves surname prefixes without presenting unrelated first-name matches", () => {
  expect(rivalsOf("find Aditi Tiw", "Aditi Tiwari", ["Aditi Dixit", "Aditi Tiwari"])).toEqual([]);
  expect(rivalsOf("find Aditi", "Aditi Tiwari", ["Aditi Dixit", "Aditi Tiwari"])).toEqual(["Aditi Dixit"]);
});
it("presses every offered action on the current record and rechecks permissions", () => {
  const scope = { role: "super_admin" } as Scope;
  const rows: WorkResult[] = [{ title: "Dues", ref: "R9", source: { tool: "query_data", args: { dataset: "fees" } },
    columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "due", label: "Dues", type: "rupees" }],
    rows: [{ batch: "Evening", due: 350 }, { batch: "Day", due: 200 }], asOf: "", basis: "" }];
  const tools = ["open_page", "make_chart", "make_file"];
  const steps = nextSteps(scope, "Show dues", [{ type: "report", title: "Dues", asOf: "", source: rows[0].source,
    stats: [], sections: [{ heading: "Amounts", columns: ["Batch", "Dues"], rows: [["Evening", "350"], ["Day", "200"]] }] }], rows, tools);
  expect(steps).toHaveLength(3);
  for (const step of steps) {
    const called = chooseStep(step.label, steps, tools)!.function;
    expect(called.name).toBe(step.tool);
    expect(called.arguments).toContain(called.name === "open_page" ? "fees" : "R9");
    expect(chooseStep(step.label, steps, [])).toBeUndefined();
  }
  expect(numericColumns(rows)).toEqual([550, 275]);
  expect(chooseStep("Send a notice", steps, tools)).toBeUndefined();
});
it("offers the second tier only after research and with the original question", () => {
  const steps = nextSteps({role:"student"} as Scope, "Maths weightage", [{ type: "sources", items: [{ title: "Exam", url: "https://example.org" }] }], [], ["research"]);
  expect(steps[1].args.question).toContain("Maths weightage Tier 2");
});

it.each([["24 of 27", "88.9%"],["180 of 248", "72.6%"], ["68.8%", "68.75%"], ["612 held 81 absent", "531 attended"],
  ["Rs 431 and Rs 822", "₹1,253"], ["20, 70", "45%"]])("allows arithmetic from %s", (facts, answer) => {
  expect(checkNumbers(answer, facts).unknown).toEqual([]);
});
it("drops unsupported claims, orphan headings and table shells without echoing guesses", () => {
  expect(checkedAnswer("Two tests taken:\n\n| Test | Marks |\n|---|---|\n| Algebra | 77.8% |\n\nPaid ₹700.", "700")).toBe("Paid ₹700.");
  expect(checkedAnswer("Paid ₹90425.", "700")).not.toContain("90425");
});
it("keeps only verified page and download links", () => {
  const text = cleanLinks("[bogus](sandbox:/mnt/data/file.pdf) [calendar](/calendar) https://false.example/file", ["/calendar"]);
  expect(text).toBe("bogus [calendar](/calendar)");
});
it("requires a page for a public figure and keeps its link alongside it", () => {
  const pages = [{ url: "https://example.org/notice", text: "There are 3,421 vacancies." }];
  expect(webAnswer("3,421 vacancies.", pages)).toContain(pages[0].url);
  expect(webAnswer("3,424 vacancies.", pages)).not.toContain("3,424");
  const bulletin = [{ ...pages[0], text: "Publication date 2026-04-08. There are 3,421 vacancies." }];
  expect(webAnswer("Published 8 April 2026, with 3,421 posts.", bulletin)).toContain("3,421 posts");
  expect(webAnswer("Published 8 May 2026.", bulletin)).not.toContain("8 May");
  expect(webAnswer("Open the official notification (PDF)", pages)).toContain("couldn’t verify");
  expect(webAnswer("[Official notice](https://example.org/notice)", pages)).toContain("couldn’t verify");
});
it.each(["₹9,480", "We have 37 students.", "91.2%", "Fees are due 8 January 2027."])("checks the proposed claim %s", s => expect(recordClaim(s)).toBe(true));
it("keeps supplied links and drops a stranded label with a fabricated address", () => {
  const answer = "Official website: https://ssc.gov.in/\nDownload: https://unread.example/file";
  expect(cleanLinks(answer, [], "Check https://ssc.gov.in please.")).toBe("Official website: https://ssc.gov.in/");
  expect(cleanLinks("See https://unread.example/file", [], "https://unread.example/")).toBe("See");
  expect(recordClaim("Add 3 to both sides to get 12.")).toBe(false);
});

it("leaves no bold label without its link and keeps the home page of an official exam site", () => {
  expect(cleanLinks("**Exam calendar:** https://unread.example/calendar\n**Notice:** **https://unread.example/n.pdf**\nDates can change.", []))
    .toBe("Dates can change.");
  expect(cleanLinks("**Official SSC website:** https://ssc.gov.in/", [])).toBe("**Official SSC website:** https://ssc.gov.in/");
  expect(cleanLinks("Check [IBPS](https://www.ibps.in).", [])).toBe("Check [IBPS](https://www.ibps.in).");
  expect(cleanLinks("See **https://unread.example/a** or **https://ssc.gov.in/** today.", [])).toBe("See  or **https://ssc.gov.in/** today.");
  // Only the home page. A page inside the site must have been read, and a lookalike is no official site.
  expect(cleanLinks("Notice https://ssc.gov.in/notice/99.pdf", [])).toBe("Notice");
  expect(cleanLinks("See [SSC](https://ssc.gov.in.example.com/) and [SSC](https://ssc.gov.in@example.com/) and [SSC](https://ssc.gov.in/?go=x)", [])).toBe("See SSC and SSC and SSC");
});

it("cites a page once for figures that follow each other and never inside a table", () => {
  const a = { url: "https://example.org/a", text: "General 75.16\nSC 62.98\nST 44.36" }, b = { url: "https://example.org/b", text: "Tier 1 has 100 questions." };
  expect(webAnswer("- General 75.16\n- SC 62.98\n- Tier 1 has 100 questions.\n- ST 44.36", [a, b])).toBe(
    "- General 75.16 [Source](https://example.org/a)\n- SC 62.98\n- Tier 1 has 100 questions. [Source](https://example.org/b)\n- ST 44.36 [Source](https://example.org/a)");
  expect(webAnswer("| Category | Marks |\n|---|---:|\n| SC | 62.98 |\n| ST | 44.36 |\n\nThis is the mains stage.", [a])).toBe(
    "| Category | Marks |\n|---|---:|\n| SC | 62.98 |\n| ST | 44.36 |\n\n[Source](https://example.org/a)\n\nThis is the mains stage.");
  expect(webAnswer("| Category | Marks |\n|---|---:|\n| SC | 62.98 |", [a])).toBe("| Category | Marks |\n|---|---:|\n| SC | 62.98 |\n\n[Source](https://example.org/a)");
});

it("groups rupees without changing paise or other numbers", () => {
  expect(indianMoney("₹997,700.25 and ₹-145000, receipt 123456")).toBe("₹9,97,700.25 and ₹-1,45,000, receipt 123456");
});

it("reads written dates as dates, beside counts and money", () => {
  const facts = '{"totals":{"net":3000},"distinct_students":3}\n{"distinct_students":180}\n{"date":"2026-12-28"}';
  for (const ok of [
    "Today, 28 December 2026, we collected ₹3,000 in net fees from 3 students.",
    "Fees collected today (28 December 2026): **₹3,000 net**, from **3 students**",
    "From December 1–28, 2026, ₹3,000 came from 3 students.",
    "Between 1st and 28th December, 3 students paid ₹3,000.",
  ]) expect(checkNumbers(ok, facts), ok).toEqual({ unknown: [], text: ok });
  for (const bad of ["In December 30 students paid.", "Today, 28 December 2026, 31 students paid.", "₹28 December fees from 3 students."])
    expect(checkNumbers(bad, facts).unknown, bad).not.toEqual([]);
});

it("does not take a status word in a sentence for a person's name", () => {
  const roster = { columns: [{ key: "student", label: "Student", type: "text" as const }, { key: "batch", label: "Batch", type: "text" as const },
    { key: "status", label: "Status", type: "text" as const }],
    rows: Array.from({ length: 180 }, (_, i) => ({ student: "Learner " + (1000 + i), batch: i < 24 ? "SSC CGL Morning" : "NDA Foundation", status: "active" })) };
  const paid = { columns: [{ key: "student", label: "Student", type: "text" as const }, { key: "mode", label: "Mode", type: "text" as const },
    { key: "net", label: "Net", type: "rupees" as const }],
    rows: [{ student: "Neel Singh", mode: "cash", net: 1000 }, { student: "Sana Patel", mode: "cash", net: 1500 }, { student: "Sam Roy", mode: "upi", net: 500 }] };
  for (const ok of ["Children studying here: 180 active students", "180 students are active.", "SSC CGL Morning has 24 students.",
    "We took ₹2,500 in cash.", "Cash came to ₹2,500 from 2 students.", "Neel Singh paid ₹1,000 in cash."])
    expect(checkNumbers(ok, "", [roster, paid]).unknown, ok).toEqual([]);
  const classes = { columns: [{ key: "batch", label: "Batch", type: "text" as const }, { key: "status", label: "Status", type: "text" as const },
    { key: "enrolled", label: "Enrolled", type: "number" as const }],
    rows: [["SSC CGL Morning", 24], ["NDA Foundation", 18], ["TGT English", 15]].map(([batch, enrolled]) => ({ batch, status: "active", enrolled })) };
  for (const ok of ["Current strength: 57 active students across 3 batches.", "We have 57 students.", "SSC CGL Morning has 24 active students."])
    expect(checkNumbers(ok, "", [classes]).unknown, ok).toEqual([]);
  for (const bad of ["We have 158 active students.", "SSC CGL Morning has 25 students."])
    expect(checkNumbers(bad, "", [classes]).unknown, bad).toHaveLength(1);
  for (const bad of ["181 active students study here.", "SSC CGL Morning has 25 students.", "We took ₹2,600 in cash.", "Neel Singh paid ₹1,500 in cash."])
    expect(checkNumbers(bad, "", [roster, paid]).unknown, bad).toHaveLength(1);
});
