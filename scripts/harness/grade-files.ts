// Run: npx tsx scripts/harness/grade-files.ts <folder of results>. Counts what the finished files really hold, apart from the product's own check.
import { readdirSync, readFileSync } from "node:fs";
import { readBack } from "@/server/ai/agent/documents/verify";

async function main() {
  const dir = process.argv[2].replace(/\/?$/, "/");
  for (const name of readdirSync(dir).filter(f => f.endsWith(".json")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const row = JSON.parse(readFileSync(dir + name, "utf8"));
    const held = [];
    for (const file of row.files ?? []) {
      const h = await readBack(new Uint8Array(readFileSync(dir + file)), file.split(".").pop());
      const text = h.sections.map(s => s.text).join("\n");
      held.push({ file, unit: h.unit, count: h.count, questions: h.questions, notes: h.notes,
        days: new Set([...text.matchAll(/\bDay\s*(\d{1,2})\b/gi)].map(m => m[1])).size || new Set([...text.matchAll(/(?:^|\n)\s*(\d{1,2})\s*\|/g)].map(m => m[1])).size });
    }
    console.log(row.id, Math.round(row.ms / 1000) + "s", "make_file=" + (row.tools ?? []).filter((t: string) => t.startsWith("make_file")).length,
      "statuses429=" + (row.statuses ?? []).filter((s: number) => s === 429).length, JSON.stringify(held), "|", String(row.answer ?? row.error).replace(/\s+/g, " ").slice(0, 260));
  }
}
main();
