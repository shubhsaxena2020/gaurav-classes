// Network check with a known public source. Do not put the expected number in the search term.
import { writeFileSync } from "node:fs";
import { readPage, researchPage } from "@/server/ai/agent/web-reader";
import { factsFrom } from "@/server/ai/agent/web-research";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const question = "How many posts are there in the new SSC CGL notification?";
const url = "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_adv_cgl_2026.pdf";
async function main() {
  const end = measureGaps();
  const check = (href:string) => {
    if (new URL(href).hostname !== "ssc.gov.in") throw Error("Unexpected source");
  };
  const signal = AbortSignal.timeout(30000);
  const home = await readPage("https://ssc.gov.in/?utm_source=test","SSC full form",check,signal).catch(()=>null);
  const page = await researchPage(url,check,signal).catch(()=>null);
  const facts = page ? factsFrom([page], question) : [];
  const notice = await readPage(url,question,check,signal).catch(()=>null);
  const result = {home, facts, notice, ...end()};
  writeFileSync("../gc-logs/web-round5/notice.json", JSON.stringify(result,null,2));
  console.log(home?.title, facts[0]?.vacancies, notice?.quote);
  if (facts[0]?.vacancies !== 12256 || !notice?.quote.includes("12,256")) process.exitCode = 1;
}
void main();
