import { expect, it } from "vitest";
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
