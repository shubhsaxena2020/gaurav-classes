/**
 * Server-owned document bodies for the WP-08 reissue tools. A body is built HERE, from the centre's own records, read through the CALLER's
 * scope (the same server functions the screens use), so a document can never show more than the screen it copies. No model or caller text is
 * ever put into a body: the only free values are the issuer's display name and the date.
 *  - receipt: the issued-receipt snapshot (getReceipt), so a reissue shows what the ORIGINAL showed, not today's balance.
 *  - certificate: the content FROZEN when the request was approved (getCertificate); a reissue cannot change a word of it.
 *  - report card: published test results and attendance, exactly as the staff Progress page (studentProgress).
 * Everything is English, plain text, no logo, and the letterhead is the centre's name, address and phone only.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, enrolments, batches, payments, serviceRequests, students } from "@/db/schema";
import { formatDate, formatINR } from "@/lib/money";
import { studentContextById, isUuid } from "@/server/access";
import { getReceipt } from "@/server/fees";
import { studentProgress } from "@/server/progress";
import { getCertificate, CERT_TYPES, type CertificateData } from "@/server/requests";
import { branchCond, type Scope } from "@/server/scope";
import { staffStudent } from "@/server/student-access";
import type { DocSpec } from "../artifacts/docspec";
import { isOpsKind, OPS_LABEL, type OpsKind } from "./kinds";

export type Issuer = { name: string; on: string };
export type OpsRights = { studentId: string; branchId: string };
export type OpsProjection = OpsRights & { kind: OpsKind; sourceId: string; /** The original this copy was made from, e.g. "Receipt NF-00012" (no student name). */ original: string; spec: DocSpec };

type Block = DocSpec["blocks"][number];
type Cell = string | number | boolean | null;

const rs = (paise: number) => `Rs ${formatINR(paise, { symbol: false })}`;
const clip = (s: string, n = 300) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, n);
const kv = (rows: [string, Cell][]): Block => ({ type: "table", columns: ["Item", "Detail"], rows: rows.map(([a, b]) => [clip(a), typeof b === "string" ? clip(b) : b]) });
const stamp = (kindLabel: string, original: string, i: Issuer): Block => ({ type: "paragraph", text: `${kindLabel}. Original: ${original}. Reissued on ${formatDate(i.on)} by ${clip(i.name, 80) || "centre staff"}.` });
export const specDigest = (s: DocSpec): string => createHash("sha256").update(JSON.stringify(s)).digest("hex");

async function letterhead(db: DB, branchId: string) {
  const [b] = await db.select({ name: branches.name, address: branches.address, phone: branches.phone }).from(branches).where(eq(branches.id, branchId));
  return b ? { name: clip(b.name, 80), address: clip(b.address, 160), phone: clip(b.phone, 30) } : { name: "", address: "", phone: "" };
}
const head = (b: { name: string; address: string; phone: string }) => ({ header: `Gaurav Classes${b.name ? `, ${b.name}` : ""}`, footer: [b.address, b.phone].filter(Boolean).join(" | ") || undefined });

/** Cheap rights check, used at staging, at save and at EVERY download. null = this caller may not have this document right now. */
export async function opsRights(db: DB, scope: Scope, kind: OpsKind, sourceId: string): Promise<OpsRights | null> {
  if (!isUuid(sourceId)) return null;
  if (kind === "report_card") {
    const s = await staffStudent(db, scope, sourceId);
    return s ? { studentId: s.id, branchId: s.branchId } : null;
  }
  if (kind === "receipt") {
    const [p] = await db
      .select({ studentId: payments.studentId, branchId: payments.branchId, active: branches.active })
      .from(payments)
      .innerJoin(branches, eq(branches.id, payments.branchId))
      .where(and(eq(payments.id, sourceId), branchCond(scope, payments.branchId), isNull(branches.deletedAt)));
    return p?.active ? { studentId: p.studentId, branchId: p.branchId } : null;
  }
  // certificate: an APPROVED certificate request of a branch this admin holds
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") return null;
  const [r] = await db
    .select({ studentId: serviceRequests.studentId, branchId: serviceRequests.branchId, active: branches.active })
    .from(serviceRequests)
    .innerJoin(branches, eq(branches.id, serviceRequests.branchId))
    .where(and(eq(serviceRequests.id, sourceId), eq(serviceRequests.kind, "certificate"), eq(serviceRequests.status, "approved"), branchCond(scope, serviceRequests.branchId), isNull(branches.deletedAt)));
  return r?.active ? { studentId: r.studentId, branchId: r.branchId } : null;
}

async function receiptSpec(db: DB, scope: Scope, id: string, who: Issuer): Promise<Omit<OpsProjection, "kind" | "sourceId" | "studentId" | "branchId"> | null> {
  const r = await getReceipt(db, scope, id);
  if (!r) return null;
  const original = `Receipt ${r.receiptLabel}`;
  const net = r.baseFeePaise - r.discountPaise;
  const rows: [string, Cell][] = [
    ["Receipt number", r.receiptLabel],
    ["Date received", formatDate(r.receivedOn)],
    ["Received from", r.studentName],
    ...(r.guardianName ? ([["Care of", r.guardianName]] as [string, Cell][]) : []),
    ["Course", `${r.batchName} (${r.programmeName}${r.className ? `, class ${r.className}` : ""})`],
    ["Course fee", rs(r.baseFeePaise)],
    ...(r.discountPaise > 0 ? ([["Discount", `- ${rs(r.discountPaise)}`]] as [string, Cell][]) : []),
    ...(r.gstPercent > 0 ? ([[`GST at ${r.gstPercent} percent on ${rs(net)}`, rs(r.gstPaise)]] as [string, Cell][]) : []),
    ["Total payable", rs(r.totalFeePaise)],
    ["Paid before this receipt", rs(r.paidToDatePaise - r.amountPaise)],
    ["Amount received", rs(r.amountPaise)],
    ["Payment mode", `${{ cash: "Cash", upi: "UPI", bank: "Bank transfer", cheque: "Cheque" }[r.mode]}${r.reference ? `, reference ${r.reference}` : ""}`],
    ["Paid to date", rs(r.paidToDatePaise)],
    ["Balance due after this receipt", rs(r.balanceAfterPaise)],
    ...r.refunds.map((f): [string, Cell] => [`Refunded on ${formatDate(f.refundedOn)}`, rs(f.amountPaise)]),
    ["Received by", r.receivedByName || "Front desk"],
  ];
  const blocks: Block[] = [
    stamp("This is a reissued copy of a fee receipt", original, who),
    kv(rows),
    ...(r.note ? ([{ type: "paragraph", text: `Note on the original: ${clip(r.note, 300)}` }] as Block[]) : []),
    { type: "paragraph", text: "The figures are those recorded when the original receipt was issued. Fees once paid are refunded only as per centre policy." },
  ];
  const lh = head(r.branch);
  return { original, spec: { v: 1, title: `Fee receipt ${r.receiptLabel}`, subtitle: "Reissued copy", ...lh, blocks } };
}

const certSentence = (d: CertificateData): string => {
  const who = `${d.studentName}${d.className ? `, class ${d.className},` : ""}`;
  const where = `Gaurav Classes, ${d.branchName}`;
  const batchesTxt = d.batches.length ? ` in ${d.batches.join(", ")}` : "";
  if (d.type === "attendance" && d.attendance) {
    const a = d.attendance;
    return `This is to certify that ${who} is a student of ${where}${batchesTxt}, and has attended ${a.attended} of ${a.classes} recorded classes${a.percent === null ? "" : `, an attendance of ${a.percent} percent`}. Approved leave and medical leave count as attended.`;
  }
  if (d.type === "fee_paid" && d.fees) {
    const f = d.fees;
    return `This is to certify that ${who} is a student of ${where}${batchesTxt}. Fees due ${rs(f.totalPaise)}, received ${rs(f.paidPaise)}${f.balancePaise > 0 ? `, balance outstanding ${rs(f.balancePaise)}` : ", with no balance outstanding"}.`;
  }
  return `This is to certify that ${who} is a bonafide student of ${where}${batchesTxt}.`;
};

async function certificateSpec(db: DB, scope: Scope, id: string, who: Issuer): Promise<Omit<OpsProjection, "kind" | "sourceId" | "studentId" | "branchId"> | null> {
  const c = await getCertificate(db, { id: scope.userId, role: scope.role, scope }, id);
  if (!c) return null;
  const d = c.data;
  const original = `Certificate no. ${c.no}`;
  const blocks: Block[] = [
    { type: "paragraph", text: certSentence(d) },
    kv([["Certificate number", c.no], ["Originally issued on", formatDate(d.issuedOn)], ["Issued by", c.issuedBy || "the centre"]]),
    stamp("This is a reissued copy. The wording is the one frozen when the certificate was approved", original, who),
  ];
  const lh = head({ name: d.branchName, address: d.branchAddress, phone: d.branchPhone });
  return { original, spec: { v: 1, title: CERT_TYPES[d.type], subtitle: "Reissued copy", ...lh, blocks } };
}

async function reportCardSpec(db: DB, scope: Scope, studentId: string, who: Issuer): Promise<Omit<OpsProjection, "kind" | "sourceId" | "studentId" | "branchId"> | null> {
  const stu = await staffStudent(db, scope, studentId);
  const ctx = stu ? await studentContextById(db, stu.id) : null;
  if (!stu || !ctx) return null;
  const p = await studentProgress(db, ctx, new Date(`${who.on}T12:00:00+05:30`));
  const bn = await db
    .select({ name: batches.name })
    .from(enrolments)
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(and(eq(enrolments.studentId, stu.id), eq(enrolments.status, "active"), isNull(batches.deletedAt)))
    .orderBy(batches.name);
  const [sRow] = await db.select({ name: students.name }).from(students).where(eq(students.id, stu.id));
  const lh = head(await letterhead(db, stu.branchId));
  const original = `Report card as of ${formatDate(who.on)}`;
  const blocks: Block[] = [
    kv([["Student", sRow?.name ?? stu.name], ["Class", stu.className || "Not recorded"], ["Batches", bn.map((b) => b.name).join(", ") || "None active"], ["As of", formatDate(who.on)]]),
  ];
  if (p.tests.length) {
    const avg = Math.round((p.tests.reduce((a, t) => a + t.percent, 0) / p.tests.length) * 10) / 10;
    blocks.push({ type: "heading", level: 2, text: "Test results" });
    blocks.push({ type: "table", columns: ["Date", "Test", "Batch", "Score %", "Batch average %", "Rank"], rows: p.tests.map((t): Cell[] => [formatDate(t.date), clip(t.title, 120), clip(t.batchName, 60), t.percent, t.averagePercent, `${t.rank} of ${t.participants}`]) });
    blocks.push({ type: "paragraph", text: `Average score over the ${p.tests.length} published test${p.tests.length === 1 ? "" : "s"} shown: ${avg} percent.` });
  } else blocks.push({ type: "paragraph", text: "No published test results yet." });
  if (p.subjects.length) {
    blocks.push({ type: "heading", level: 2, text: "Subjects" });
    blocks.push({ type: "table", columns: ["Subject", "Tests", "Average %"], rows: p.subjects.map((s): Cell[] => [clip(s.subject, 80), s.points.length, Math.round((s.points.reduce((a, x) => a + x.percent, 0) / s.points.length) * 10) / 10]) });
  }
  const att = p.attendance.filter((m) => m.classes > 0);
  blocks.push({ type: "heading", level: 2, text: "Attendance, last six months" });
  blocks.push(att.length ? { type: "table", columns: ["Month", "Classes", "Absent", "Attendance %"], rows: att.map((m): Cell[] => [m.month, m.classes, m.absent, m.percent ?? "-"]) } : { type: "paragraph", text: "No classes recorded in the last six months." });
  blocks.push(stamp("This report card is generated from the centre's records and covers published results only", original, who));
  return { original, spec: { v: 1, title: "Report card", subtitle: clip(sRow?.name ?? stu.name, 120), ...lh, blocks } };
}

/** Null when the caller may not have this document or it cannot be built (never a half-built document). */
export async function loadOpsProjection(db: DB, scope: Scope, kind: OpsKind, sourceId: string, who: Issuer): Promise<OpsProjection | null> {
  if (!isOpsKind(kind)) return null;
  const rights = await opsRights(db, scope, kind, sourceId);
  if (!rights) return null;
  const built = kind === "receipt" ? await receiptSpec(db, scope, sourceId, who) : kind === "certificate" ? await certificateSpec(db, scope, sourceId, who) : await reportCardSpec(db, scope, sourceId, who);
  if (!built) return null;
  return { kind, sourceId, ...rights, ...built };
}
export { OPS_LABEL };
