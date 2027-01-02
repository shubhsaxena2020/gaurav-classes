import { partOf } from "@/server/ai/agent/research/engine";
import { checkAnswers, withoutSelfPraise } from "@/server/ai/agent/self-check";
import { expect, it, vi } from "vitest";
import { createTestDb } from "@/db";
import { students } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { deepResearch } from "@/server/ai/agent/deep-research";
import { fromSearch } from "@/server/ai/agent/research/engine";
import { hitsIn, resetWebSearch, webSearch, webCopy } from "@/server/ai/agent/research/web";
import { fileRequest } from "@/server/ai/agent/documents/spec";
import "@/server/ai/agent/make-file";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { findPassage, missingFigures, supportedSentences } from "@/server/ai/agent/research/match";
import { chosenPages, jsonIn, research, shortlist, type Deps, type Doc } from "@/server/ai/agent/research/engine";
import { sscLeads } from "@/server/ai/agent/research/sources";

const notice = "https://ssc.gov.in/notice.pdf";
const pages = [
  "Notice of Combined Graduate Level Examination, 2026\nDated 21.05.2026",
  "Last date and time for receipt of online applications 22.06.2026 (23:00 hours)\nTentative vacancies: There are approx.12,256\nvacancies.",
];

it("finds a passage across line breaks and refuses one the document does not hold", () => {
  expect(findPassage(pages, "There are approx. 12,256 vacancies.")).toBe(2);
  expect(findPassage(pages, "There are approx. 15,000 vacancies.")).toBe(0);
  expect(findPassage(pages, "Last date and time for receipt … 22.06.2026")).toBe(2);
  expect(missingFigures("12256", "approx.12,256 vacancies")).toEqual([]);
  expect(missingFigures("12,526", "approx.12,256 vacancies")).toEqual(["12526"]);
  expect(supportedSentences("There are 12,256 posts. The fee is 900.", "12,256")).toEqual({ text: "There are 12,256 posts.", removed: 1 });
});

it("reads the SSC list, leaving out the long roll number files", () => {
  const leads = sscLeads([{ headline: "CGL &amp; result", createdAt: "2026-05-14T10:00:00Z", attachments: [
    { path: "uploads\\a\\write up.pdf", type: "application/pdf", size: 900_000 },
    { path: "uploads\\a\\LIST_2.pdf", type: "application/pdf", size: 900_000 },
  ] }]);
  expect(leads).toEqual([{ url: "https://ssc.gov.in/api/attachment/uploads/a/write%20up.pdf", title: "CGL & result", date: "2026-05-14" }]);
});

it("offers the subject's own documents first and keeps the pages that answer a part", () => {
  const leads = [{ url: "https://x.gov.in/steno.pdf", title: "Stenographer result", date: "2026-12-01" },
    { url: "https://x.gov.in/cgl.pdf", title: "Combined Graduate Level notice", date: "2026-05-21" }];
  const parts = [{ id: "p1", label: "vacancies", words: ["vacancies", "2026"] }];
  expect(shortlist(leads, ["Combined Graduate Level"], parts, new Set())[0].url).toContain("cgl");
  const long = ["title page", "x".repeat(500), "Tentative vacancies: 12,256"];
  expect(chosenPages(long, [], parts, 40)).toContain("[page 3]");
  expect(jsonIn<{ a: number }>("Here: {\"a\":1} done }")).toEqual({ a: 1 });
});

// A scripted model: it plans, picks, claims one true and one invented figure, and its claims are checked.
function deps(read: Deps["read"], replies: (prompt: string) => unknown): Deps {
  return {
    ask: async (_system, prompt) => JSON.stringify(replies(prompt)),
    authorities: [{ id: "ssc", about: "SSC" }], catalog: async () => [{ url: notice, title: "Notice of Combined Graduate Level Examination, 2026", date: "2026-05-21" }],
    read, search: async () => null, official: () => true, allow: () => {}, today: "2027-01-02",
    signal: AbortSignal.timeout(20_000), deadline: Date.now() + 200_000,
  };
}

it("keeps only checked figures, corrects on the second reading and reports what stayed open", async () => {
  const doc: Doc = { url: notice, title: "Notice of Combined Graduate Level Examination, 2026", pages, official: true, links: [] };
  let picks = 0;
  const report = await research("vacancies, last date and cut-off of CGL 2026", deps(async () => ({ ...doc }), prompt => {
    if (prompt.includes("Plan research")) return { subject: ["Combined Graduate Level"], authorities: ["ssc"],
      parts: [{ label: "vacancies", words: ["vacancies"] }, { label: "last date", words: ["last date"] }, { label: "cut-off", words: ["cut-off"] }] };
    if (prompt.includes("Still to find")) { picks++; return { open: picks === 1 ? [{ n: 1, for: ["p1"] }] : [] }; }
    if (prompt.includes("Check each claim")) return { verdicts: [{ id: "c1", verdict: "yes" }, { id: "c2", verdict: "fix", value: "22.06.2026", name: "Last date to apply" }] };
    if (prompt.includes("checked facts")) return { headline: "There are 12,256 vacancies. The fee is 100.", order: ["c2", "c1"] };
    return { facts: [
      { part: "p1", name: "Vacancies 2026", value: "12,256", quote: "Tentative vacancies: There are approx.12,256 vacancies." },
      { part: "p2", name: "Last date", value: "2026", quote: "Last date and time for receipt of online applications 22.06.2026" },
      { part: "p3", name: "Cut-off UR", value: "150.5", quote: "Cut-off for UR was 150.5 marks" },
    ] };
  }));
  expect(report.claims.map(c => [c.value, c.page])).toEqual([["12,256", 2], ["22.06.2026", 2]]);
  expect(report.checked).toMatchObject({ claims: 3, passage: 2, recheck: 2, corrected: 1, removed: 1, sentences: 1, skipped: false });
  expect(report.headline).toBe("There are 12,256 vacancies.");
  expect(report.open.join()).toContain("cut-off");
});

it("does not say a second reading ran when it failed", async () => {
  const doc: Doc = { url: notice, title: "Notice 2026", pages, official: true, links: [] };
  const report = await research("vacancies", deps(async () => doc, prompt => {
    if (prompt.includes("Plan research")) return { authorities: ["ssc"], parts: [{ label: "vacancies", words: ["vacancies"] }] };
    if (prompt.includes("Still to find")) return { open: [{ n: 1 }] };
    if (prompt.includes("Check each claim")) throw Error("timeout");
    if (prompt.includes("checked facts")) return {};
    return { facts: [{ part: "p1", name: "Vacancies", value: "12,256", quote: "There are approx.12,256 vacancies." }] };
  }));
  expect(report.claims).toHaveLength(1);
  expect(report.checked).toMatchObject({ skipped: true, recheck: 0 });
});

it("solves written answers again without the key and rewrites the wrong line only", async () => {
  const blocks = [{ type: "heading", text: "Answer key" }, { type: "list", items: ["1. 12 x 12 = ? Answer: 124", "2. 2 + 2 = ? Answer: 4"] }];
  const prompts: string[] = [];
  const replies = [
    '{"items":[{"n":1,"question":"12 x 12 = ?","answer":"124","line":"L1"},{"n":2,"question":"2 + 2 = ?","answer":"4","line":"L2"}]}',
    '{"answers":[{"n":1,"answer":"144"},{"n":2,"answer":"4"}]}',
    '{"wrong":[{"n":1,"answer":"144","line":"1. 12 x 12 = ? Answer: 144"}]}',
  ];
  const result = await checkAnswers(blocks, async (_system, prompt) => { prompts.push(prompt); return replies.shift()!; });
  expect(prompts[1]).not.toContain("124");
  expect(blocks[1].items).toEqual(["1. 12 x 12 = ? Answer: 144", "2. 2 + 2 = ? Answer: 4"]);
  expect(result?.note).toBe("Checked: 2 written answers solved again without the key; 1 corrected (question 1).");
});

it("says so when the second solving could not run, and does nothing without a key", async () => {
  const fail = async () => { throw Error("busy"); };
  expect((await checkAnswers([{ type: "paragraph", text: "Answer: B" }], fail))?.note).toContain("could not be checked");
  expect(await checkAnswers([{ type: "paragraph", text: "Fees are due on Monday." }], fail)).toBeNull();
});

it("drops the model's own claim that it checked its answers", () => {
  expect(withoutSelfPraise("The file is ready. I've double-checked all the answers. Fees are unchanged.")).toBe("The file is ready.  Fees are unchanged.");
  expect(withoutSelfPraise("I checked the records and found two dues.")).toBe("I checked the records and found two dues.");
});

it("does not let a figure of another year answer a part", () => {
  const parts = [{ id: "p1", label: "CGL 2023 cut-offs", words: [] }, { id: "p2", label: "latest notice", words: [] }];
  expect(partOf(parts, "p1", "CGL 2025 Tier-I cut-off UR")).toBe("other");
  expect(partOf(parts, "p1", "CGL 2023 Tier-I cut-off UR")).toBe("p1");
  expect(partOf(parts, "p2", "CGL 2025 result date")).toBe("p2");
});

const block = (url: string, body: string) => "Title: N/A\nURL: " + url + "\nPublished: 2026-05-21T00:00:00.000Z\nAuthor: N/A\nHighlights:\n" + body;
const answer = (...blocks: string[]) => new Response("event: message\ndata: " + JSON.stringify({ result: { content: [{ type: "text", text: blocks.join("\n\n---\n\n") }] } }) + "\n\n");

it("reads the search service's reply, asks again when busy, caches, and then leaves it alone", async () => {
  expect(hitsIn(block("https://ssc.gov.in/a%20b.pdf", "Cut-off\n\n---\n\n") + "\n\n---\n\n" + block("https://x.in/p", "two")))
    .toMatchObject([{ url: "https://ssc.gov.in/a%20b.pdf", title: "a b.pdf", date: "2026-05-21" }, { url: "https://x.in/p", text: "two" }]);
  resetWebSearch({ gap: 5, retry: 5 });
  const replies = [new Response("", { status: 429 }), answer(block("https://ssc.gov.in/n.pdf", "Notice")), new Response("", { status: 429 }), new Response("", { status: 429 }), new Response("", { status: 429 })];
  const fetch = vi.fn(async (..._: unknown[]) => replies.shift()!);
  vi.stubGlobal("fetch", fetch);
  try {
    const signal = AbortSignal.timeout(5000);
    expect(await webSearch("SSC CGL notice", signal)).toMatchObject([{ url: "https://ssc.gov.in/n.pdf" }]);
    await webSearch("ssc cgl notice", signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await webSearch("IBPS PO notice", signal)).toBeNull();
    expect(await webSearch("RRB NTPC notice", signal)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(5);
  } finally { vi.unstubAllGlobals(); resetWebSearch(); }
});

it("treats a rate-limit notice as busy, not as an empty result, and one unreadable page does not stop the search", async () => {
  const reply = (result: object) => new Response("data: " + JSON.stringify({ result }) + "\n\n");
  const limited = () => reply({ _meta: { "ai.exa/rateLimited": true }, content: [{ type: "text", text: "You've hit the free rate limit." }] });
  resetWebSearch({ gap: 1, retry: 1 });
  const replies = [limited(), answer(block("https://ssc.gov.in/n.pdf", "Notice")), reply({ isError: true, content: [{ type: "text", text: "CRAWL_TIMEOUT" }] }),
    answer(block("https://ssc.gov.in/m.pdf", "Other")), limited(), limited(), limited()];
  vi.stubGlobal("fetch", vi.fn(async () => replies.shift()!));
  try {
    const signal = AbortSignal.timeout(5000);
    expect(await webSearch("SSC CGL notice", signal)).toHaveLength(1);
    expect(await webCopy("https://upsssc.gov.in/x", signal)).toBeNull();
    expect(await webSearch("SSC GD notice", signal)).toHaveLength(1);
    expect(await webSearch("SSC JE notice", signal)).toBeNull();
    expect(await webSearch("SSC MTS notice", signal)).toBeNull();
    expect(replies).toHaveLength(0);
  } finally { vi.unstubAllGlobals(); resetWebSearch(); }
});

it("sends only public topic words to the web search, never a name or number from the centre's records", async () => {
  const db = await createTestDb("multi");
  const [student] = await db.select().from(students).limit(1);
  const scope = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  await setSwitch(db, makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), DEMO_IDS.geeta, "assistant", true);
  resetWebSearch({ gap: 1, retry: 1 });
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: { body?: unknown }) => { sent.push(String(init?.body)); return answer(); }));
  const queries = ["SSC CGL 2026 notice official pdf", "result of " + student.name, "SSC help 98765 43210", "SSC CGL 2025 cut off"];
  const llm = { name: "scripted", model: "scripted", chat: async () => ({ content: JSON.stringify({ parts: queries.map(query => ({ label: "SSC CGL part", query })) }), toolCalls: [] }) };
  try {
    await deepResearch({ db, scope, llm, ip: "127.0.0.1", now: new Date() } as never, "Research SSC CGL 2026 notice and cut off", { budget: 70_000 });
  } finally { vi.unstubAllGlobals(); resetWebSearch(); }
  const all = sent.join(" ");
  expect(all).toContain("SSC CGL 2026 notice official pdf");
  expect(all).toContain("SSC CGL 2025 cut off");
  expect(all).not.toContain(student.name);
  expect(all).not.toMatch(/98765/);
});

it("takes two official results and one other from each search", () => {
  const hit = (url: string) => ({ url, title: url });
  const chosen = fromSearch([{ part: "p1", hits: ["blog", "a.gov", "b.gov", "c.gov", "news"].map(hit) }, { part: "p2", hits: [hit("a.gov")] }], url => url.endsWith(".gov"), new Set());
  expect(chosen).toEqual([{ url: "a.gov", parts: ["p1", "p2"] }, { url: "blog", parts: ["p1"] }, { url: "b.gov", parts: ["p1"] }]);
});

it("lets made-up sums through an exercise block, and still refuses invented centre figures and trial files", async () => {
  const db = await createTestDb("multi");
  const [student] = await db.select().from(students).limit(1);
  const scope = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  await setSwitch(db, makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), DEMO_IDS.geeta, "assistant", true);
  const llm = { name: "scripted", model: "scripted", chat: async () => ({ content: '{"items":[]}', toolCalls: [] }) };
  const ctx = () => ({ db, scope, llm, ip: "127.0.0.1", now: new Date(), results: new WorkResults(), refused: [], userText: "Make a practice sheet" });
  const make = (context: unknown, title: string, blocks: unknown[]) =>
    toolByName("make_file")!.prepare(context as never, fileRequest.parse({ title, format: "pdf", blocks }));
  const exercise = { type: "exercise", items: [{ question: "Find the compound interest on 24000 at 15% for 2 years.", answer: "7740" }] };
  await expect(make(ctx(), "Practice sheet", [exercise])).resolves.toMatchObject({ kind: "answer" });
  const claim = { type: "paragraph", text: "Our centre has 437 students and a 96% pass rate." };
  await expect(make(ctx(), "Centre notice", [claim])).rejects.toThrow("Unverified number");
  await expect(make(ctx(), "Practice sheet", [exercise, claim])).rejects.toThrow("Unverified number");
  await expect(make(ctx(), "Sheet", [{ type: "exercise", items: [{ question: "What does " + student.name + " owe on 24000?", answer: "100" }] }]))
    .rejects.toThrow("must not name anyone");
  const turn = ctx();
  await expect(make(turn, "Centre notice", [claim, { type: "paragraph", text: "Results will be announced to every family soon after the checking is over." }])).rejects.toThrow("Unverified number");
  await expect(make(turn, "Probe Test A", [{ type: "paragraph", text: "ok" }])).rejects.toThrow("never a trial file");
}, 120_000);
