// A daily look at the official lists. It only notes that a newer notice may exist, with its link.
// Stored values are never changed here: a person reads the new document and rebuilds the library.
import { constants } from "node:crypto";
import { request } from "node:https";
import { rootCertificates } from "node:tls";
import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { todayIST } from "@/lib/money";
import { authorities, type Lead } from "../research/sources";
import { library, readOn, type Exam } from "./index";
import { upssscIntermediate } from "./upsssc-ca";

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
  "ibps-po": { source: "ibps", headline: /PO\/\s?MTs/i },
  "ibps-clerk": { source: "ibps", headline: /\bCSA\b|customer service associate/i },
  "sbi-po": { source: "sbi", headline: /probationary officer/i },
  "sbi-clerk": { source: "sbi", headline: /junior associate/i },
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

// Several of these servers only speak the older TLS renegotiation, which fetch refuses; the certificate is still checked.
const ask = (url: string, signal: AbortSignal, method: "GET" | "POST", ca?: string[]) => new Promise<string>((resolve, reject) => {
  const call = request(url, { method, signal, ca, secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
    headers: { "User-Agent": "GauravClassesResearch/1", ...(method === "POST" ? { "Content-Type": "application/json; charset=utf-8", "Content-Length": 2 } : {}) } }, response => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on("error", reject).on("data", (chunk: Buffer) => { chunks.push(chunk); if ((size += chunk.length) > 2_000_000) call.destroy(Error("List too long")); })
      .on("end", () => {
        if (response.statusCode !== 200) return reject(Error("Official list unavailable"));
        try {
          // SBI compresses its page although nothing asked for it.
          const raw = Buffer.concat(chunks);
          resolve((response.headers["content-encoding"] === "gzip" ? gunzipSync(raw, { maxOutputLength: 5_000_000 }) : raw).toString("utf8"));
        } catch (error) { reject(error); }
      });
  });
  call.on("error", reject).end(method === "POST" ? "{}" : undefined);
});
const post = (url: string, signal: AbortSignal, ca?: string[]) => ask(url, signal, "POST", ca);

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const links = (html: string) => [...html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => ({ href: m[1]!, text: plain(m[2]!) }));
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** IBPS prints "01 Jul 26" before each title on its updates page. */
export const ibpsLeads = (page: string): Lead[] => links(page).flatMap(({ href, text }) => {
  const m = text.match(/^(\d\d) ([A-Z][a-z]{2}) (\d\d) (.+)$/), month = m ? months.indexOf(m[2]!) + 1 : 0;
  return m && month ? [{ title: m[4]!, url: new URL(href, "https://www.ibps.in/").href, date: "20" + m[3] + "-" + String(month).padStart(2, "0") + "-" + m[1] }] : [];
});

/** SBI prints no date beside a file; its address carries the moment of upload. The post's name heads each block. */
export const sbiLeads = (page: string): Lead[] => page.split(/data-type-role="/).slice(1).flatMap(block => {
  const role = block.slice(0, block.indexOf('"'));
  return links(block).flatMap(({ href, text }) => {
    const at = Number(href.match(/[?&]t=(\d{13})\b/)?.[1]);
    return at && href.startsWith("/documents/") ? [{ title: role + ": " + text, url: new URL(href, "https://sbi.bank.in/").href, date: todayIST(new Date(at)) }] : [];
  });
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
  upsssc: async (signal: AbortSignal) => upssscLeads(await post("https://upsssc.gov.in/Default.aspx/GetNotice", signal, [...rootCertificates, upssscIntermediate])),
  ibps: async (signal: AbortSignal) => ibpsLeads(await ask("https://www.ibps.in/index.php/crp-updates/", signal, "GET")),
  sbi: async (signal: AbortSignal) => sbiLeads(await ask("https://sbi.bank.in/web/careers/current-openings", signal, "GET")),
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
// The day each exam's official list was last read, and the day a read failed.
const mark = (kind: "looked" | "failed", exam: string) => kind + ":" + exam;
const note = (db: DB, kind: "looked" | "failed", exam: string) => db.execute(sql`INSERT INTO ai_public_notices(url,board,title,body,checked)
  VALUES(${mark(kind, exam)},${mark(kind, exam)},${kind},${todayIST()},${Date.now()})
  ON CONFLICT(url) DO UPDATE SET body=excluded.body, checked=excluded.checked`);

export async function watchExams(db: DB, from = sources, signal: AbortSignal = AbortSignal.timeout(12_000)) {
  const lists = new Map<string, Promise<Lead[] | null>>();
  // Every list is asked at once, so one slow site cannot use up the time of the others.
  for (const { source } of Object.values(watched))
    if (!lists.has(source)) lists.set(source, from[source](signal).then(l => l.length ? l : null, () => null));
  let marked = 0;
  for (const exam of library.exams) {
    const rule = watched[exam.id];
    if (!rule) continue;
    // An official list is never empty, so an empty reading is a failed one too.
    const leads = await lists.get(rule.source)!;
    if (!leads) { await note(db, "failed", exam.id); continue; }
    await note(db, "looked", exam.id);
    await db.execute(sql`DELETE FROM ai_public_notices WHERE url=${mark("failed", exam.id)}`);
    for (const n of newerThan(exam, leads)) {
      await db.execute(sql`INSERT INTO ai_public_notices(url,board,title,body,checked)
        VALUES(${n.url},${board(exam.id)},${n.title.slice(0, 300)},${n.date},${Date.now()}) ON CONFLICT(url) DO NOTHING`);
      marked++;
    }
  }
  return marked;
}

const rowsOf = (result: unknown) => (("rows" in (result as object) ? (result as { rows: unknown }).rows : result) as { url: string; title: string; body: string }[]);

/** Notices noted since the library was read. */
export async function newerNotices(db: DB, exam: Exam): Promise<Newer[]> {
  const result = await db.execute(sql`SELECT url,title,body FROM ai_public_notices WHERE board=${board(exam.id)} ORDER BY body DESC LIMIT 5`);
  return rowsOf(result).filter(r => r.body > readOn(exam)).map(r => ({ url: r.url, title: r.title, date: r.body }));
}

/** When the official list was last read, and since when reading it has failed. Empty when never tried. */
export async function lastLook(db: DB, exam: string): Promise<{ looked?: string; failed?: string }> {
  const result = await db.execute(sql`SELECT url,title,body FROM ai_public_notices WHERE url IN (${mark("looked", exam)},${mark("failed", exam)})`);
  return Object.fromEntries(rowsOf(result).map(r => [r.title, r.body]));
}
