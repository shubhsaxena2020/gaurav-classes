/** Money is stored as integer paise. These helpers are the only place rupee text is parsed or shown. */

/** The current time in ms; a function so pages that need "now" do not call Date.now() inline during render. */
export const nowMs = () => Date.now();

export const rupeesToPaise = (r: number) => Math.round(r * 100);

/** Parses "1,500", "1500.50" or "Rs 1500" into paise; null when not a non-negative amount with at most 2 decimals. */
export function parseRupees(raw: string): number | null {
  const s = raw.replace(/[\s,₹]|rs\.?/gi, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function formatINR(paise: number, opts: { symbol?: boolean } = {}): string {
  const rupees = (opts.symbol === false ? paise : Math.abs(paise)) / 100;
  const whole = Number.isInteger(rupees);
  const txt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(rupees);
  if (opts.symbol === false) return txt;
  return `${paise < 0 ? "−" : ""}₹${txt}`;
}

/** Plain decimal rupees for form inputs ("1500" or "1500.5"). */
export const paiseToInput = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

/** Today's date (YYYY-MM-DD) in India, independent of the server time zone. */
const indiaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
export const todayIST = (now = new Date()) => indiaDay.format(now);

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const formatDate = (isoDate: string) =>
  new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${isoDate}T00:00:00Z`));

/** Splits `total` into `n` instalments in whole paise; the remainder goes to the first ones so the sum is exact. */
export function splitAmount(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

/** GST on an amount in paise (percent is a whole number, 0 = off). */
export const gstOn = (amountPaise: number, percent: number) => Math.round((amountPaise * percent) / 100);

/** UPI deep link understood by every UPI app. `am` is rupees with two decimals. */
export function upiLink(opts: { vpa: string; payeeName: string; amountPaise?: number; note?: string }): string {
  const q = new URLSearchParams({ pa: opts.vpa, pn: opts.payeeName, cu: "INR" });
  if (opts.amountPaise && opts.amountPaise > 0) q.set("am", (opts.amountPaise / 100).toFixed(2));
  if (opts.note) q.set("tn", opts.note.slice(0, 40));
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`;
}

export const receiptLabel = (prefix: string, no: number) => `${prefix || "RC"}-${String(no).padStart(5, "0")}`;

/** A real calendar date written YYYY-MM-DD (rejects 2026-02-31, which Date.parse silently rolls into March, and years Postgres cannot store). */
export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  if (y < 1900 || y > 2200) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "2026-12-05T18:30" typed in India time -> the real instant; null when it is not a real date and time. */
export function parseIstLocal(v: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  if (!m || !isRealDate(m[1])) return null;
  const d = new Date(`${v}:00+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}
