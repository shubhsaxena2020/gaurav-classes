import { mkdirSync, writeFileSync } from "node:fs";
import { fetchPage } from "@/server/ai/agent/web-fetch";
import { researchPage } from "@/server/ai/agent/web-reader";

async function probe(host: string) {
  const url = "https://" + host + "/";
  const signal = AbortSignal.timeout(16000);
  const rules = await fetchPage(url + "robots.txt", signal, () => {}).then(p => "200 " + p.type, e => e.status ?? e.code ?? e.name);
  const page = await researchPage(url, () => {}, signal).then(p => ({ url: p.url, title: p.title, characters: p.body.length }),
    e => ({ error: e.code ?? e.message }));
  return { host, rules, ...page };
}
async function main() {
  const hosts = ["ssc.gov.in", "ibps.in", "upsssc.gov.in", "uppbpb.gov.in", "rrbcdg.gov.in"];
  const results = [];
  for (let i = 0; i < hosts.length; i += 2) results.push(...await Promise.all(hosts.slice(i,i+2).map(probe)));
  mkdirSync("../gc-logs/web-round4", { recursive: true });
  writeFileSync("../gc-logs/web-round4/official.json", JSON.stringify(results, null, 2));
  console.table(results);
}
void main();
