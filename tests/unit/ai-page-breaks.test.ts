import { expect, it } from "vitest";
import { pdf } from "@/server/ai/agent/documents/pdf";
import { readBack } from "@/server/ai/agent/documents/verify";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { WorkResults } from "@/server/ai/agent/work";

const pages = async (blocks: unknown[]) => {
  const doc = await resolveSpec(fileSpec.parse({ format: "pdf", title: "Duty list", blocks }), new WorkResults(), new Date("2027-01-02"), undefined as never);
  const out = await pdf(doc);
  return (await readBack(new Uint8Array(out.bytes), "pdf")).sections.map(s => s.heading + " " + s.text);
};
const table = (rows: number) => ({ type: "own_table", columns: ["Day", "Duty"], rows: Array.from({ length: rows }, (_, i) => ["row" + (i + 1) + "x", "Open the centre"]) });
const count = (page: string) => page.match(/row\d+x/g)?.length ?? 0;

it("never leaves one table row alone on the last page", async () => {
  const alone: number[] = [];
  let longest = 0;
  for (let n = 25; n <= 75; n++) {
    const made = await pages([table(n)]);
    longest = Math.max(longest, made.length);
    if (made.length > 1 && count(made.at(-1)!) === 1) alone.push(n);
  }
  expect(longest).toBeGreaterThan(1);
  expect(alone).toEqual([]);
}, 240_000);

it.each([["text", { type: "paragraph", text: "follows-here and then more words" }], ["table", { type: "own_table", columns: ["Day", "Duty"], rows: [["follows-here", "a"], ["b", "c"]] }]])("never leaves a heading alone at the foot of a page, before %s", async (_, next) => {
  const alone: number[] = [];
  let longest = 0;
  for (let n = 25; n <= 55; n++) {
    const made = await pages([{ type: "list", items: Array.from({ length: n }, (_, i) => "Line " + i) }, { type: "heading", text: "Rules of the hall" }, next]);
    longest = Math.max(longest, made.length);
    if (made.some(p => p.includes("Rules of the hall") !== p.includes("follows-here"))) alone.push(n);
  }
  expect(longest).toBeGreaterThan(1);
  expect(alone).toEqual([]);
}, 240_000);
