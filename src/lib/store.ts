import { z } from "zod";
import { UserError } from "./errors";

export const kinds = ["Book", "Printed notes", "Test series", "Recorded course", "Live course", "Centre item"] as const;
export const statuses = ["New", "Paid", "Ready", "Handed over", "Cancelled"] as const;
export type Status = typeof statuses[number];
export const digital = (kind: string) => kind === "Test series" || kind.endsWith("course");
export const modeSchema = z.enum(["cash", "upi", "bank", "cheque"]);
export const amount = z.number().int().min(0).max(2_000_000_000);
export const lineSchema = z.object({
  productId: z.uuid().optional(), enrolmentId: z.uuid().optional(), instalmentId: z.uuid().optional(),
  name: z.string().trim().min(1).max(160), qty: z.number().int().min(1).max(999),
  price: amount.positive(), discount: amount, percent: z.boolean(), rate: z.number().int().min(0).max(10000),
  hsn: z.string().trim().max(12),
});
export type Line = z.infer<typeof lineSchema> & { batchId?: string; testsOnly?: boolean };
export const single = (name: string, price: number): Line => ({ name, price, qty: 1, discount: 0, percent: false, rate: 0, hsn: "" });

// Prices and flat discounts in paise. GST and percentage discounts in basis points.
export function calculate(lines: Line[], round: boolean, interstate = false) {
  let gross = 0, discount = 0, cgst = 0, sgst = 0, igst = 0;
  const items = lines.map((l) => {
    const base = l.price * l.qty;
    if (base > 2_000_000_000) throw new UserError("Line amount is too large.");
    const off = l.percent ? Math.round(base * l.discount / 10000) : l.discount;
    if (off > base || (l.percent && l.discount > 10000)) throw new UserError("Discount exceeds the line amount.");
    const tax = Math.round((base - off) * l.rate / 10000);
    const central = Math.floor(tax / 2);
    gross += base;
    discount += off;
    if (interstate) igst += tax;
    else {
      cgst += central;
      sgst += tax - central;
    }
    return { ...l, off, tax, net: base - off + tax };
  });
  const exact = gross - discount + cgst + sgst + igst;
  const total = round ? Math.round(exact / 100) * 100 : exact;
  if (total > 2_000_000_000) throw new UserError("Bill amount is too large.");
  return { items, gross, discount, cgst, sgst, igst, adjustment: total - exact, total };
}

export function financialYear(date: string) {
  const start = Number(date.slice(0, 4)) - (date.slice(5, 7) < "04" ? 1 : 0);
  return start + "-" + String(start + 1).slice(-2);
}

const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
function spell(n: number): string {
  if (n < 20) return small[n];
  for (const [size, unit] of [[10000000, "crore"], [100000, "lakh"], [1000, "thousand"], [100, "hundred"]] as const) {
    if (n >= size) return spell(Math.floor(n / size)) + " " + unit + (n % size ? " " + spell(n % size) : "");
  }
  return "xx xx twenty thirty forty fifty sixty seventy eighty ninety".split(" ")[Math.floor(n / 10)] + (n % 10 ? " " + small[n % 10] : "");
}
export const inWords = (n: number) => "Rupees " + spell(Math.floor(n / 100)) + (n % 100 ? " and " + spell(n % 100) + " paise" : "") + " only";
