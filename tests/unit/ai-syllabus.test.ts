import { expect, it, vi } from "vitest";
import * as documents from "@/server/ai/testgen/extract";
import * as web from "@/server/ai/agent/web-fetch";
import { researchPage } from "@/server/ai/agent/web-reader";
import { factsFrom } from "@/server/ai/agent/web-research";

it.each([["Tier 1", "Quantitative Aptitude"], ["Tier II", "Computer Knowledge"]])(
  "returns the requested %s syllabus with its subjects and source page", (stage, subject) => {
    const url = "https://ssc.gov.in/example.pdf";
    const body = [
      "SSC CGL — important dates and registration",
      "Scheme of Tier-I examination. Subjects: General Intelligence, General Awareness, Quantitative Aptitude and English Comprehension.",
      "Scheme of Tier-II examination. Subjects: Mathematical Abilities, Reasoning Ability and Computer Knowledge.",
    ].join("\f");
    const [fact] = factsFrom([{ title: "SSC CGL", url, date: "", body, links: [] }], "SSC CGL " + stage + " syllabus");
    expect(fact.url).toBe(url);
    expect(fact.quote).toContain(subject);
    expect(fact.passages[0]).toContain(stage === "Tier 1" ? "PDF p. 2" : "PDF p. 3");
  },
);

it("shares concurrent extraction of the same public notice and releases it after reading", async () => {
  using fetch = vi.spyOn(web, "fetchPage").mockResolvedValue({
    url: new URL("https://ssc.gov.in/notice.pdf"), type: "application/pdf", bytes: Buffer.from("notice"), cacheable: true,
  });
  using parse = vi.spyOn(documents, "extractPdfText").mockResolvedValue({
    pages: ["Public syllabus for the examination"], pageCount: 2, textPages: 1, truncated: true,
  });
  const read = () => researchPage("https://ssc.gov.in/notice.pdf", () => {}, AbortSignal.timeout(5000));
  const pages = await Promise.all([read(), read(), read()]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(parse).toHaveBeenCalledTimes(1);
  expect(pages.every(p => p.title.includes("partial"))).toBe(true);
  await read();
  expect(parse).toHaveBeenCalledTimes(2);
});
