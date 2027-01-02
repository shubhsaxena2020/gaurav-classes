// The exam library: facts copied from official documents, each with its address, page, quoted words and dates.
// library.json is built and verified outside the app; nothing here changes a stored value.
import data from "./library.json";

export const examFields = ["notice_number", "notice_date", "application_dates", "correction_dates", "exam_dates", "posts_total", "posts_up",
  "age", "education", "physical", "pattern", "syllabus", "cutoff"] as const;
export type ExamField = typeof examFields[number];
export type ExamDocument = { url: string; title: string; date: string; read: string };
export type ExamValue = { field: ExamField; year: string; label: string; value: string; doc: string; page: number; quote: string;
  /** A later document gives another figure for the same item; that one applies. */
  replacedBy?: string;
  /** Read from a scanned page by text recognition and checked by eye only for a sample. */
  scanned?: boolean };
export type Exam = { id: string; name: string; body: string; list: string; values: ExamValue[];
  missing: { field: ExamField; year: string; label: string; looked: string }[] };

export const library = data as unknown as { documents: Record<string, ExamDocument>; exams: Exam[] };
export const examById = (id: string) => library.exams.find(e => e.id === id);

const document = (id: string) => library.documents[id];
/** The day the exam's documents were last read. */
export const readOn = (exam: Exam) => exam.values.map(v => document(v.doc).read).sort().at(-1) ?? "";

export type ExamFact = ExamValue & ExamDocument & { title: string };

/** Values of one exam, newest cycle first; a replaced figure follows the one that replaced it. */
export function examFacts(id: string, want: { fields?: readonly string[]; year?: string } = {}): ExamFact[] {
  const exam = examById(id);
  if (!exam) return [];
  return exam.values.filter(v => (!want.fields?.length || want.fields.includes(v.field)) && (!want.year || v.year === want.year))
    .map(v => ({ ...v, ...document(v.doc) }))
    .sort((a, b) => b.year.localeCompare(a.year) || examFields.indexOf(a.field) - examFields.indexOf(b.field) || Number(!!a.replacedBy) - Number(!!b.replacedBy));
}

/** Says a last date that has passed or falls within seven days. `today` is YYYY-MM-DD in India. Reads the stored label and value only. */
export function deadline(fact: Pick<ExamValue, "field" | "label" | "value">, today: string): string | undefined {
  if (fact.field !== "application_dates" && fact.field !== "correction_dates") return;
  const dates = [...fact.value.matchAll(/(\d{1,2})[-./](\d{1,2})[-./](\d{4})/g)].map(m => m[3] + "-" + m[2]!.padStart(2, "0") + "-" + m[1]!.padStart(2, "0"));
  // One date under "opens" is a start, not a last date.
  if (!dates.length || (dates.length === 1 && /\bopen/i.test(fact.label))) return;
  const days = Math.round((Date.parse(dates.at(-1)!) - Date.parse(today)) / 86_400_000);
  if (days < 0) return "This date has passed";
  if (days === 0) return "Closes today";
  if (days <= 7) return "Closes in " + days + (days === 1 ? " day" : " days");
}

/** What the library holds, short enough to hand to the research planner. */
export const heldIndex = () => library.exams.filter(e => e.values.length).map(e => {
  const years = [...new Set(e.values.map(v => v.year))].sort().reverse();
  return e.id + " = " + e.name + "; " + years.map(y => y + ": " + [...new Set(e.values.filter(v => v.year === y).map(v => v.field))].join(" ")).join("; ");
}).join("\n");
