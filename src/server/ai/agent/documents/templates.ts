import { UserError } from "@/lib/errors";
import { formatDate, formatINR, isRealDate } from "@/lib/money";
import type { WorkResult, Cell, Column } from "../work";
import type { Block, Grid, Format } from "./spec";

export const templates = ["dues_by_batch", "balance_reminders", "fee_reminders", "attendance_register", "marksheet", "daily_receipts"] as const;
type Template = typeof templates[number];
const para = (text: string): Block => ({ type: "paragraph", text });
const col = (key: string, label: string, type: Column["type"] = "text"): Column => ({ key, label, type });
const total = (rows: WorkResult["rows"], key: string) => rows.reduce((s, r) => s + Math.round(Number(r[key]) * 100), 0);

export function officeBlocks(template: Template, r: WorkResult, format: Format, phones?: Map<string, string>, half = false): Block[] {
  const dataset = { dues_by_batch: "fees", balance_reminders: "fees", fee_reminders: "fees", attendance_register: "attendance", marksheet: "test_results", daily_receipts: "payments" }[template];
  const requireColumns = (...keys: string[]) => {
    if (r.source.args.dataset !== dataset || keys.some(key => !r.columns.some(c => c.key === key)))
      throw new UserError("Read " + dataset + " with all columns and no grouping first.");
  };
  if (!r.rows.length) return [para("No matching records.")];
  switch (template) {
    case "dues_by_batch": {
      const keys = ["student", "total", "paid", "balance"];
      requireColumns("batch", ...keys);
      const columns = keys.map(key => r.columns.find(c => c.key === key)!);
      const groups = Map.groupBy(r.rows.filter(row => Number(row.balance) > 0), row => String(row.batch));
      if (!groups.size) return [para("There are no outstanding balances.")];
      return [...groups].map(([title, rows]) => ({ type: "table", title, columns,
        basis: "Outstanding balance " + formatINR(total(rows, "balance")), rows: rows.map(row => keys.map(key => row[key])) }));
    }
    case "balance_reminders":
    case "fee_reminders": {
      const all = template === "balance_reminders";
      const amount = all ? "balance" : "overdue";
      requireColumns("student_id", "student", "batch", amount, "next_due");
      if (format !== "pdf" && format !== "docx") throw new UserError("Choose PDF or Word for family letters.");
      const records = r.rows.filter(row => Number(row[amount]) > 0);
      const letters: Block[] = [];
      for (const rows of Map.groupBy(records, row => row.student_id).values()) {
        if (letters.length) letters.push({ type: "page_break" });
        const name = String(rows[0].student);
        const phone = phones?.get(String(rows[0].branch));
        if (half && rows.length > 3) throw new UserError("Use full pages for families with more than three overdue enrolments.");
        letters.push({ type: "heading", text: "Fee reminder for " + name }, para("Dear parent or guardian,"),
          para("Our records show an " + (all ? "outstanding balance" : "overdue amount") + " of " + formatINR(total(rows, amount)) + " for " + name + ". The details are below."),
          { type: "table", title: all ? "Outstanding fees" : "Overdue fees", basis: "", columns: [col("batch", "Batch"), col("next_due", "First unpaid instalment", "date"), col(amount, all ? "Balance" : "Overdue", "rupees")],
            rows: rows.map(row => [row.batch, row.overdue_since ?? row.next_due, row[amount]]) },
          para((all ? "Please follow your instalment schedule." : "Please pay the overdue amount at the centre.") + " If you have already paid, please share the receipt with the office so we can update our records."),
          ...half ? [] : [para("If you have a question about the amount or need to discuss the payment schedule, please speak to the accounts team."), para("Thank you,")],
          para("Accounts team, Gaurav Classes" + (phone ? "   ·   " + phone : "")));
      }
      return letters.length ? letters : [para(all ? "There are no outstanding balances." : "No overdue fees were recorded.")];
    }
    case "attendance_register": {
      requireColumns("student", "student_id", "batch", "batch_id", "date", "status");
      const first = r.rows[0], month = String(first.date).slice(0, 7);
      if (!isRealDate(month + "-01") || r.rows.some(x => x.batch_id !== first.batch_id || !String(x.date).startsWith(month)))
        throw new UserError("Choose one batch and one calendar month for the register.");
      const [year, m] = month.split("-").map(Number);
      const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
      const columns = [col("student", "Student"), ...Array.from({ length: days }, (_, i) => col(String(i + 1), String(i + 1)))];
      const rows = [...Map.groupBy(r.rows, x => x.student_id).values()].map(list => {
        const row: Cell[] = [list[0].student, ...Array(days).fill("")];
        for (const x of list) row[Number(String(x.date).slice(-2))] = ["present", "late", "absent", "leave", "medical"].map((k, j) => {
          const n = Number(x[k] ?? (String(x.status).includes(k) ? 1 : 0));
          return n ? ["P", "L", "A", "E", "M"][j] + (n > 1 ? n : "") : "";
        }).filter(Boolean).join("/");
        return row;
      }).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      const period = new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
      return [{ type: "table", columns, rows, title: first.batch + "   /   " + period,
        basis: "P present   ·   L late   ·   A absent   ·   E excused leave   ·   M medical   ·   Blank means no record. Numbers count lessons.", register: true }];
    }
    case "marksheet": {
      requireColumns("student", "test_id", "test", "score", "maximum", "rank", "batch");
      if (new Set(r.rows.map(x => x.test_id)).size !== 1) throw new UserError("Choose one test for a marksheet.");
      const rows = [...r.rows].sort((a, b) => Number(a.rank) - Number(b.rank));
      return [{ type: "table", title: String(rows[0].test), basis: "Rank and marks for submitted tests",
        columns: [col("rank", "Rank", "number"), col("student", "Student"), col("batch", "Batch"), col("score", "Marks", "number"),
          col("maximum", "Out of", "number"), col("percent", "Score", "percent")],
        rows: rows.map(x => [x.rank, x.student, x.batch, x.score, x.maximum, x.maximum && x.score != null ? Number(x.score) * 100 / Number(x.maximum) : null]) }];
    }
    case "daily_receipts": {
      requireColumns("date", "receipt", "student", "mode", "received", "refunded", "net");
      const out: Grid[] = [];
      const days = Map.groupBy(r.rows, row => String(row.date));
      if (format === "xlsx" && days.size > 1) {
        const pick = ["date", "receipt", "student", "mode", "received", "refunded", "net"].map(k => r.columns.find(c => c.key === k)!);
        return [{ type: "table", dayTotals: true, title: "Daily collections", basis: "", columns: pick,
          rows: [...days.keys()].sort().flatMap(day => days.get(day)!.map(row => pick.map(c => row[c.key]))) }];
      }
      for (const day of [...days.keys()].sort()) {
        const rows = days.get(day)!;
        const pick = ["receipt", "student", "mode", "received", "refunded", "net"].map(k => r.columns.find(c => c.key === k)!);
        const g: Grid = { type: "table", title: formatDate(day), basis: "", columns: pick, rows: rows.map(row => pick.map(c => row[c.key])) };
        if (format !== "xlsx") g.rows.push(["Daily total", "", "", ...["received", "refunded", "net"].map(k => total(rows, k) / 100)]);
        out.push(g);
      }
      return out;
    }
  }
}
