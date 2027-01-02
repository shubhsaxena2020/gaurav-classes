import { partOf } from "@/server/ai/agent/research/engine";
import { checkAnswers, withoutSelfPraise } from "@/server/ai/agent/self-check";
import { expect, it } from "vitest";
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
