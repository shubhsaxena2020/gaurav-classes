// A daily look at the official lists. It only notes that a newer notice may exist, with its link.
// Stored values are never changed here: a person reads the new document and rebuilds the library.
import { constants } from "node:crypto";
import { request } from "node:https";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { authorities, type Lead } from "../research/sources";
import { library, readOn, type Exam } from "./index";

export type Newer = { url: string; title: string; date: string };
/** How each exam is named in its board's own headlines. Only official list text is matched, never anything a person typed. */
export const watched: Record<string, { source: keyof typeof sources; headline: RegExp }> = {
  "ssc-cgl": { source: "ssc", headline: /combined graduate level/i },
  "ssc-chsl": { source: "ssc", headline: /combined higher secondary/i },
  "ssc-gd": { source: "ssc", headline: /constable \(gd\)/i },
  "ssc-mts": { source: "ssc", headline: /multi[- ]?tasking/i },
  "ssc-cpo": { source: "ssc", headline: /sub-inspector in delhi police/i },
  "ssc-je": { source: "ssc", headline: /junior engineer/i },
  "up-police-constable": { source: "constable", headline: /आरक्षी नागरिक पुलिस/ },
  "upsi": { source: "si", headline: /उप\s?निरीक्षक नागरिक पुलिस/ },
  "upsssc-pet": { source: "upsssc", headline: /प्रारम्भिक अर्हता परीक्षा/ },
  "upsssc-lekhpal": { source: "upsssc", headline: /लेखपाल/ },
  "uptet": { source: "upessc", headline: /UP-?TET/i },
  "super-tet": { source: "upessc", headline: /05\/2026/ },
  "up-tgt": { source: "upessc", headline: /\bTGT\b/ },
  "up-pgt": { source: "upessc", headline: /\bPGT\b/ },
};

async function uppbpb(category: number, signal: AbortSignal): Promise<Lead[]> {
  const response = await fetch("https://www.uppbpb.gov.in/Master/GetNoticeDetail", { method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": "GauravClassesResearch/1" },
    body: "{noticeId: 2,CategoryId: " + category + " }" });
  if (!response.ok) throw Error("Police board list unavailable");
  const rows = await response.json() as { Subject?: string; filename?: string; fileURL?: string; NoticeDate?: string }[];
  return rows.map(r => ({ title: (r.Subject ?? "").replace(/\s+/g, " ").trim(),
    url: r.filename ? "https://www.uppbpb.gov.in/FilesUploaded/Notice/" + encodeURI(r.filename) : r.fileURL ?? "",
    // The board prints midnight in India as a millisecond count.
    date: new Date(Number((r.NoticeDate ?? "").replace(/\D/g, "")) + 19_800_000 || 0).toISOString().slice(0, 10) }));
}

type Notice = { entry_Date?: string; notice_Caption?: string; href_URL?: string };
export const upssscLeads = (reply: string): Lead[] => ((JSON.parse(reply) as { d?: { data?: Notice[] } }).d?.data ?? []).map(n => ({
  title: (n.notice_Caption ?? "").replace(/\s+/g, " ").trim(),
  url: new URL(n.href_URL || "AllNotifications.aspx", "https://upsssc.gov.in/").href,
  date: (n.entry_Date ?? "").replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3") }));

// These servers only speak the older TLS renegotiation, which fetch refuses; the certificate is still checked.
const post = (url: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
  const call = request(url, { method: "POST", signal, secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Length": 2, "User-Agent": "GauravClassesResearch/1" } }, response => {
    let body = "";
    response.setEncoding("utf8").on("data", chunk => { body += chunk; if (body.length > 2_000_000) call.destroy(Error("List too long")); })
      .on("end", () => response.statusCode === 200 ? resolve(body) : reject(Error("Official list unavailable")));
  });
  call.on("error", reject).end("{}");
});

type Ad = { title?: string; date?: string; notice_title_english?: string; notice_details?: string; notice_date?: string };
/** UPESSC answers with a JSON string that holds the list; the file address sits inside a piece of HTML. */
export const upesscLeads = (...replies: string[]): Lead[] => replies.flatMap(r => JSON.parse(JSON.parse(r) as string) as Ad[]).flatMap(n => {
  const file = (n.notice_details ?? n.title ?? "").match(/href="([^"]+\.pdf)"/i)?.[1];
  return file ? [{ title: (n.notice_title_english ?? n.title ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    url: new URL(file, "https://www.upessc.up.gov.in/").href, date: (n.date ?? n.notice_date ?? "").slice(0, 10) }] : [];
});

export const sources = {
  ssc: (signal: AbortSignal) => authorities.find(a => a.id === "ssc")!.list!(signal),
  constable: (signal: AbortSignal) => uppbpb(11, signal),
  si: (signal: AbortSignal) => uppbpb(10, signal),
  upsssc: async (signal: AbortSignal) => upssscLeads(await post("https://upsssc.gov.in/Default.aspx/GetNotice", signal)),
  upessc: async (signal: AbortSignal) => upesscLeads(...await Promise.all(["Get_Advertisments", "Get_press_relise"]
    .map(name => post("https://www.upessc.up.gov.in/Home/" + name, signal)))),
};

export function newerThan(exam: Exam, leads: Lead[]): Newer[] {
  const rule = watched[exam.id], read = readOn(exam);
  if (!rule || !read) return [];
  const held = new Set(exam.values.map(v => library.documents[v.doc].url));
  return leads.filter((l): l is Newer => !!l.date && l.date > read && !held.has(l.url) && /^https:\/\//.test(l.url) && rule.headline.test(l.title))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
}

// The notes live in the public notice table under their own names, so no new table is needed.
const board = (exam: string) => "newer:" + exam;

export async function watchExams(db: DB, from = sources, signal: AbortSignal = AbortSignal.timeout(40_000)) {
  const lists = new Map<string, Promise<Lead[]>>();
  let marked = 0;
  for (const exam of library.exams) {
    const rule = watched[exam.id];
    if (!rule) continue;
    if (!lists.has(rule.source)) lists.set(rule.source, from[rule.source](signal).catch(() => []));
    for (const n of newerThan(exam, await lists.get(rule.source)!)) {
      await db.execute(sql`INSERT INTO ai_public_notices(url,board,title,body,checked)
        VALUES(${n.url},${board(exam.id)},${n.title.slice(0, 300)},${n.date},${Date.now()}) ON CONFLICT(url) DO NOTHING`);
      marked++;
    }
  }
  return marked;
}

/** Notices noted since the library was read. */
export async function newerNotices(db: DB, exam: Exam): Promise<Newer[]> {
  const result = await db.execute(sql`SELECT url,title,body FROM ai_public_notices WHERE board=${board(exam.id)} ORDER BY body DESC LIMIT 5`);
  const rows = ("rows" in result ? result.rows : result) as unknown as { url: string; title: string; body: string }[];
  return rows.filter(r => r.body > readOn(exam)).map(r => ({ url: r.url, title: r.title, date: r.body }));
}
