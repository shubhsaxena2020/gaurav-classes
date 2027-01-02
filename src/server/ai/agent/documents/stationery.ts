import { UserError } from "@/lib/errors";
import { cells, labels, type Block, type Spec } from "./spec";

type Style = "centre" | "title" | "name" | "section" | "text" | "field" | "signature" | "head" | "cell" | "photo" | "caption" | "space";
export type PrintRow = { values: string[]; style: Style; height: number; size: number; centred: boolean };
export type PrintLayout = { pages: PrintRow[][]; ids?: string[][]; landscape: boolean; framed: boolean };

function infer(title: string) {
  if (/certificate/i.test(title)) return "certificate";
  if (/notice/i.test(title)) return "notice";
  if (/joining letter/i.test(title)) return "letter";
  if (/admission form/i.test(title)) return "form";
  if (/^fee receipt( book)?$/i.test(title)) return "receipt";
  if (/time ?table|study plan|handout/i.test(title)) return "poster";
}

// A single set of printable rows drives both the editable Word document and its PDF counterpart.
export function printLayout(spec: Spec, blocks: Block[], date: string, centre = "", reserved = 0): PrintLayout | undefined {
  const layout = spec.layout === "poster" && /notice/i.test(spec.title) ? "notice" : spec.layout ?? infer(spec.title);
  const cards = /\b(?:id|identity)\s*cards?\b/i.test(spec.title);
  if (cards) {
    const list = blocks.find((b): b is import("./spec").Grid => b.type === "table");
    const name = list?.columns.findIndex(c => /^(student|name)$/.test(c.key)) ?? -1;
    const batch = list?.columns.findIndex(c => c.key === "batch") ?? -1;
    if (!list?.rows.length || name < 0 || batch < 0) throw new UserError("Use a student roster with student and batch for ID cards.");
    const roll = list.columns.findIndex(c => /^(roll|admission)(_?(no|number))?$/i.test(c.key));
    if (spec.format === "pdf") return {
      pages: [], landscape: false, framed: false,
      ids: list.rows.map(row => [String(row[name]), String(row[batch]), roll >= 0 && row[roll] ? list.columns[roll].label + " " + row[roll] : ""]),
    };
    const pages: PrintRow[][] = [];
    for (const [i, row] of list.rows.entries()) {
      if (i % 4 === 0) pages.push([]);
      pages.at(-1)!.push(
        { style: "head", values: [[centre, "Student ID"].filter(Boolean).join("     /     ")], height: 32, size: 14, centred: true },
        { style: "photo", values: [[row[name], row[batch], roll >= 0 && row[roll] ? list.columns[roll].label + " " + row[roll] : ""].filter(Boolean).join("\n"), "Photo"], height: 90, size: 15, centred: true },
        { style: "cell", values: ["Student signature ____________________", "Centre seal"], height: 32, size: 10, centred: true },
        { style: "space", values: [""], height: 20, size: 1, centred: false });
    }
    return { pages, framed: false, landscape: false };
  }
  if (/study plan/i.test(spec.title)) return;
  if (!layout || spec.blocks.some(b => !["heading", "paragraph", "list", "fields", "signatures", "table", "blank_table"].includes(b.type))) return;
  const certificate = layout === "certificate", notice = layout === "notice", receipt = layout === "receipt";
  const timetable = /time ?table/i.test(spec.title);
  const framed = certificate || notice;
  const landscape = spec.landscape ?? (certificate || timetable);
  const room = (landscape ? 490 : 732) - reserved - (spec.extra_margin_mm ?? 0) * 144 / 25.4;
  const grids = blocks.flatMap(b => b.type === "table" ? [b] : []);
  if (timetable && !spec.blank && (!grids.length || grids.every(g => g.rows.every(r => r.every(v => !v)))))
    throw new UserError("Read timetable for the requested batch with query_data, then use a table with weekday, start, end, subject, teacher and room. Only use blank for an explicitly blank poster.");
  const fields = spec.blocks.flatMap(b => b.type === "fields" ? b.labels.map((label, i) => ({ label, value: b.values?.[i] ?? "" })) : []);
  // A letter written with its greeting but no name field still goes to that person.
  const greeting = spec.blocks.flatMap(b => b.type === "paragraph" ? [/^\s*dear\s+([^,:\n]{2,80}?)\s*[,:]/i.exec(b.text)?.[1]] : []).find(Boolean);
  const signs = spec.blocks.flatMap(b => b.type === "signatures" ? b.labels : []);
  if (layout === "form" && spec.blocks.some(b => b.type === "table" && !spec.blank)) return;
  const roster = certificate ? grids[0] : undefined;
  if (roster && (!roster.rows.length || roster.rows.length > 500)) throw new UserError("Choose between one and 500 certificate recipients.");
  const pages = (roster?.rows ?? [[]]).map(row => {
    const rows: PrintRow[] = [];
    const add = (style: Style, value: string | string[], height: number, size: number, centred = framed) =>
      rows.push({ style, values: Array.isArray(value) ? value : [value], height, size, centred });
    const gap = (h: number) => { if (h > 0) add("space", "", h, 1); };
    const fill = (remaining: number) => gap(Math.max(8, remaining - rows.reduce((s, r) => s + r.height, 0)));
    const get = (pattern: RegExp) => {
      const index = roster?.columns.findIndex(c => pattern.test(c.key) || pattern.test(c.label)) ?? -1;
      return String(row[index] || fields.find(f => pattern.test(f.label))?.value || pattern.test("name") && greeting || "____________________________");
    };
    const signature = (defaults: string[]) => add("signature", signs.length ? signs : defaults, receipt ? 31 : 44, receipt ? 10 : 12, true);
    if (certificate) {
      gap(16);
      if (centre) add("centre", centre, 48, centre.length > 40 ? 16 : 22);
      add("title", spec.title, 68, 34);
      add("text", "This is to certify that", 36, 16);
      const recipient = get(/^(awarded to|name|student|student name|recipient)$/i);
      add("name", recipient, 60, Math.min(30, Math.max(12, Math.floor((landscape ? 2250 : 1500) / recipient.length))));
      const rank = roster?.columns.findIndex(c => c.key === "rank") ?? -1;
      const reason = fields.find(f => /recognition|achievement|reason|contribution/i.test(f.label))?.value;
      const subject = get(rank >= 0 ? /^test$/i : /^(course|programme|batch)$/i);
      // The longest sentence written for the certificate says what it is for.
      const own = spec.blocks.flatMap(b => b.type === "paragraph" ? [b.text] : []).sort((a, b) => b.length - a.length)[0];
      add("text", rank >= 0 ? "secured rank " + row[rank] + " in" : reason || own || "has successfully completed", 44, 15);
      if (!(reason || own?.endsWith(".")) || !subject.startsWith("___")) add("section", subject, 43, 21);
      add("text", fields.find(f => /date/i.test(f.label))?.value || date, 34, 13);
      fill(room - 56);
      signature(["Course teacher", "Centre head"]);
      return rows;
    }
    for (const copy of receipt ? ["Centre copy", "Student copy"] : [""]) {
      const start = rows.reduce((s, r) => s + r.height, 0);
      add("centre", [centre, copy || date].filter(Boolean).join("     /     "), notice ? 58 : receipt ? 21 : 30, notice ? 18 : receipt ? 10 : 12);
      if (spec.subtitle && spec.subtitle !== centre.split("  ·  ")[0] && !timetable) add("text", spec.subtitle, 28, 12);
      const joining = layout === "letter" && /joining|appointment/i.test(spec.title);
      if (joining) {
        gap(32);
        add("text", "To", 26, 13);
        add("section", get(/^(name|to|recipient)$/i), 32, 15);
        add("text", get(/^branch$/i), 30, 13);
        gap(32);
        add("section", "Subject  ·  " + spec.title, 44, 16);
        add("text", "Dear " + get(/^(name|to|recipient)$/i) + ",", 46, 13);
        add("text", "We are pleased to welcome you as " + get(/^(position|role)$/i) +
          ". Your joining date is " + get(/^joining date$/i) + ". Please arrive by " + get(/^reporting time$/i) + ".", 68, 13);
      } else add("title", spec.title, notice ? 112 : receipt ? 28 : 58, notice ? 40 : receipt ? 17 : 26);
      const admission = layout === "form" && /admission/i.test(spec.title);
      if (admission) add("photo", ["", "Photo"], 60, 11);
      if (admission) add("caption", ["", "Attach a recent passport-size photograph"], 34, 9, true);
      if (admission && !grids.length && fields.every(f => !f.value)) {
        const labels = fields.length > 1 ? fields.map(f => f.label) : ["Student’s full name", "Date of birth", "Gender", "Category", "Father’s name", "Mother’s name",
          "Mobile", "WhatsApp number", "Home address", "Email", "Last school and marks", "Class", "Course", "Batch time",
          "ID type", "Fee agreed", "Admission date", "How did you hear about us?", "Emergency contact", "Relationship"];
        for (let i = 0; i < labels.length; i += 2) add("field", labels.slice(i, i + 2), 29, 11);
        gap(16);
        add("section", "Declaration", 28, 15);
        add("text", "I confirm that the details given above are correct to the best of my knowledge.", 34, 12);
        add("cell", ["Office use     /     Admission no. __________________     Verified by __________________"], 42, 11);
        fill(room - 65);
        signature(["Student or guardian", "Admissions officer"]);
        return rows;
      }
      let grid = 0;
      for (const b of spec.blocks) {
        if (joining && (b.type === "heading" || b.type === "paragraph" && /^\s*(?:to\b|dear\b|yours\b|we are pleased)/i.test(b.text))) continue;
        if (timetable && b.type === "paragraph" && /time ?table/i.test(b.text)) continue;
        if (b.type === "heading" && !spec.title.toLowerCase().includes(b.text.toLowerCase()))
          add("section", b.text, notice ? 70 : layout === "form" ? 28 : 37, notice ? 26 : 15);
        if (b.type === "paragraph" || b.type === "list") {
          for (const text of b.type === "paragraph" ? [b.text] : b.items) {
            const size = notice ? landscape ? 20 : 23 : 13;
            add("text", text, Math.max(2, Math.ceil(text.length * size / (landscape ? 1250 : 850))) * size * 1.55, size);
          }
        }
        // The joining letter words these itself. Anything else that was given, such as the salary, is listed under it.
        if (b.type === "fields" && joining) b.labels.forEach((label, i) => {
          if (b.values?.[i] && !/^(name|to|recipient|branch|position|role|joining date|reporting time)$/i.test(label)) add("text", label + ":  " + b.values[i], 26, 13);
        });
        if (b.type === "fields" && !joining) {
          const stride = notice ? 1 : 2;
          for (let i = 0; i < b.labels.length; i += stride)
            add("field", b.labels.slice(i, i + stride).map((s, j) => [s, b.values?.[i + j]].filter(Boolean).join("   ")),
              notice ? 67 : receipt ? 27 : 29, notice ? 19 : receipt ? 10 : 11);
        }
        if (b.type === "table" || b.type === "blank_table") {
          const g = grids[grid++];
          if (admission && b.type === "blank_table" && b.columns.length === 1 && /photo/i.test(b.caption)) continue;
          if (b.type === "blank_table" || b.caption && !timetable) add("section", g.title, receipt ? 20 : 35, receipt ? 11 : 15);
          add("head", labels(g), timetable ? 40 : receipt ? 21 : 32, timetable ? 15 : receipt ? 9 : 11, true);
          const height = Math.min(52, Math.max(30, Math.floor((room - 155) / g.rows.length)));
          for (const r of g.rows) add("cell", cells(g, r), timetable ? height : receipt ? 21 : 39, timetable ? 15 : receipt ? 10 : 11, true);
        }
      }
      if (joining) add("text", "Yours sincerely,", 52, 13);
      if (receipt || signs.length || layout === "letter") {
        fill(start + (receipt ? 306 : room - 65));
        signature(["Authorised signature"]);
      }
      if (copy === "Centre copy") gap(28);
    }
    return rows;
  });
  return { pages, framed, landscape };
}
