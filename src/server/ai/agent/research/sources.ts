// Where the issuing authorities publish. Every entry is only a starting point: all facts come from documents that are read.
import { readJsonBounded } from "../../testgen/web";
import { boards } from "../web-notices";
import { official } from "../web-reader";
import { publicUrl } from "../web-fetch";
import { checkSite } from "../web-robots";

export type Lead = { url: string; title: string; date?: string };

const SSC = "https://ssc.gov.in/api/general-website/portal/records";
type SscRecord = { headline?: string; createdAt?: string; attachments?: { path?: string; size?: number; type?: string }[] };
const saved = new Map<string, { until: number; leads: Lead[] }>();

export function sscLeads(records: SscRecord[]) {
  const leads: Lead[] = [];
  for (const record of records) {
    for (const file of record.attachments ?? []) {
      // Roll number lists run to thousands of pages and hold no answers. The write-up beside them does.
      if (!file.path || file.type !== "application/pdf" || (file.size ?? 0) > 8_000_000 || /^LIST|_LIST|^cgle_LIST/i.test(file.path.split("\\").at(-1)!)) continue;
      const title = (record.headline ?? "").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
      leads.push({ url: "https://ssc.gov.in/api/attachment/" + encodeURI(file.path.replaceAll("\\", "/")), title, date: record.createdAt?.slice(0, 10) });
    }
  }
  return leads;
}

/** The SSC site is a script shell. Its own public list of notices, results and vacancies is what the site itself reads. */
async function ssc(signal: AbortSignal) {
  const lists = await Promise.allSettled(["notice-boards", "results", "tentative-vacancy"].map(async type => {
    const old = saved.get(type);
    if (old && old.until > Date.now()) return old.leads;
    const url = SSC + "?contentType=" + type + "&key=createdAt&order=DESC&language=english&isPaginationRequired=false&attributes=id,headline,examId,createdAt";
    await checkSite(url, signal);
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { "User-Agent": "GauravClassesResearch/1", Accept: "application/json" } });
    if (!response.ok) throw Error("SSC list unavailable");
    const { data } = await readJsonBounded<{ data?: SscRecord[] }>(response, 3_000_000);
    const leads = sscLeads(data ?? []);
    if (leads.length) saved.set(type, { until: Date.now() + 30 * 60_000, leads });
    return leads;
  }));
  return lists.flatMap(r => r.status === "fulfilled" ? r.value : []);
}

const board = (name: string) => boards.find(b => b.name === name)!;
const seeded = (name: string) => [board(name).listing, ...board(name).seeds];

/** `pages` are read for their links. `list` returns leads directly. */
export const authorities: { id: string; about: string; pages: string[]; list?: (signal: AbortSignal) => Promise<Lead[]> }[] = [
  { id: "ssc", about: "Staff Selection Commission: CGL, CHSL, MTS, GD, CPO, Steno. Notices, results with cut-offs, vacancies", pages: [], list: ssc },
  { id: "ibps", about: "IBPS banking exams: PO, Clerk, SO, RRB officer and assistant", pages: ["https://www.ibps.in/", ...seeded("IBPS")] },
  { id: "sbi", about: "State Bank of India recruitment", pages: seeded("SBI") },
  { id: "rrb", about: "Railway Recruitment Boards: NTPC, Group D, ALP, JE", pages: ["https://www.rrbbnc.gov.in/", ...seeded("RRB")] },
  { id: "upsssc", about: "UP Subordinate Services Selection Commission: PET and Group C posts", pages: ["https://upsssc.gov.in/AllNotifications.aspx", ...seeded("UPSSSC")] },
  { id: "uppolice", about: "UP Police Recruitment and Promotion Board: constable, SI", pages: ["https://www.uppbpb.gov.in/", ...seeded("UP Police")] },
  { id: "ctet", about: "Central Teacher Eligibility Test", pages: ["https://ctet.nic.in/", ...seeded("CTET")] },
  { id: "upessc", about: "UP Education Service Selection Commission: TGT, PGT, UPTET", pages: seeded("TGT") },
  { id: "upsc", about: "Union Public Service Commission: civil services, NDA, CDS", pages: ["https://upsc.gov.in/", ...seeded("NDA")] },
  { id: "defence", about: "Air Force AFCAT and army recruitment", pages: seeded("Airforce") },
];

export const officialSite = (url: string) => {
  const host = publicUrl(url).hostname;
  return official(host) || /\.(?:gov|nic)\.in$/.test(host) || /(?:^|\.)(?:rbi\.org|ncert\.nic|nta\.ac)\.in$/.test(host);
};
