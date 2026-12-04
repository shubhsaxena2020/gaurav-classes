import { createHash } from "node:crypto";

/**
 * A small RFC 5545 (iCalendar) writer for the calendar download. Classes are timed events in Asia/Kolkata (with the VTIMEZONE the format requires);
 * tests, holidays, notice deadlines and homework due dates are all-day events. Lines end in CRLF and are folded at 75 octets, text values are escaped,
 * and every UID is derived from the event itself, so downloading the same month twice (or after a small change) updates the entry instead of doubling it.
 */
export type IcsEvent = {
  /** IST calendar day, YYYY-MM-DD. */
  date: string;
  title: string;
  description?: string;
  /** Minutes after midnight IST. Both set = a timed event; otherwise the event lasts the whole day. */
  startMin?: number;
  endMin?: number;
  /** A cancelled class stays in the file, marked STATUS:CANCELLED, so a calendar that already has it can strike it out. */
  cancelled?: boolean;
  /** Distinguishes events that share a day, title and time. */
  key?: string;
};

export const IST_TZ = "Asia/Kolkata";
const CRLF = "\r\n";

/** TEXT values: backslash, semicolon, comma and line breaks are escaped (RFC 5545 3.3.11). */
export const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");

/** Content lines are folded at 75 octets; a continuation line starts with one space. Never splits a multi-byte character. */
export function fold(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    if (bytes + n > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
      limit = 74; // the leading space of a continuation line counts
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join(CRLF + " ");
}

const compactDate = (d: string) => d.replace(/-/g, "");
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}00`;
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export const icsUid = (e: IcsEvent, domain = "gaurav-classes") => `${createHash("sha1").update([e.date, e.startMin ?? "", e.endMin ?? "", e.title, e.key ?? ""].join("|")).digest("hex").slice(0, 24)}@${domain}`;

/** One VEVENT as lines (not yet folded). */
function vevent(e: IcsEvent, now: Date): string[] {
  const lines = ["BEGIN:VEVENT", `UID:${icsUid(e)}`, `DTSTAMP:${stamp(now)}`];
  if (e.startMin !== undefined) {
    const end = Math.min(Math.max(e.endMin ?? e.startMin + 60, e.startMin + 1), 24 * 60 - 1);
    lines.push(`DTSTART;TZID=${IST_TZ}:${compactDate(e.date)}T${hhmm(e.startMin)}`, `DTEND;TZID=${IST_TZ}:${compactDate(e.date)}T${hhmm(end)}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${compactDate(e.date)}`, `DTEND;VALUE=DATE:${compactDate(addDay(e.date))}`);
  }
  lines.push(`SUMMARY:${escapeText(e.cancelled ? `Cancelled: ${e.title}` : e.title)}`);
  if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.cancelled) lines.push("STATUS:CANCELLED");
  lines.push("TRANSP:" + (e.startMin !== undefined && !e.cancelled ? "OPAQUE" : "TRANSPARENT"), "END:VEVENT");
  return lines;
}

/** The whole calendar file. IST has no daylight saving, so the VTIMEZONE is a single fixed STANDARD rule. */
export function buildIcs(events: IcsEvent[], opts: { name: string; now?: Date }): string {
  const now = opts.now ?? new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Gaurav Classes//Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(opts.name)}`,
    `X-WR-TIMEZONE:${IST_TZ}`,
    "BEGIN:VTIMEZONE",
    `TZID:${IST_TZ}`,
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0530",
    "TZOFFSETTO:+0530",
    "TZNAME:IST",
    "END:STANDARD",
    "END:VTIMEZONE",
    ...events.flatMap((e) => vevent(e, now)),
    "END:VCALENDAR",
  ];
  return lines.map(fold).join(CRLF) + CRLF;
}
