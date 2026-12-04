import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { audit } from "@/lib/audit";
import { clientIp, getUser, scopeOf, selectedBranchId } from "@/lib/auth";
import { csvRows, rupeesCsv, toCsv } from "@/lib/csv";
import { CHILD_COOKIE } from "@/lib/family";
import { can } from "@/lib/permissions";
import { parentChildren, viewerContext } from "@/server/access";
import { listStaffHomework } from "@/server/homework";
import { familyScopeOf, studentStatement } from "@/server/ledger";
import { listRemarks } from "@/server/remarks";
import { MAX_EXPORT_PAGE } from "@/server/paging";
import { narrow } from "@/server/scope";
import { staffWins } from "@/server/wins";

export const dynamic = "force-dynamic";

const MAX_ROWS = 5000;
type Chunk = { rows: (string | number)[][]; next: string | null };

/** Streams a CSV a page at a time (never more than MAX_ROWS rows), so memory stays flat on a big centre. */
function stream(header: string[], filename: string, nextChunk: (cursor: string | null) => Promise<Chunk>) {
  let cursor: string | null = null;
  let sent = 0;
  let started = false;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (!started) {
        started = true;
        ctrl.enqueue(enc.encode(`﻿${toCsv(header, [])}`));
        return;
      }
      const c = await nextChunk(cursor);
      ctrl.enqueue(enc.encode(csvRows(c.rows)));
      sent += c.rows.length;
      cursor = c.next;
      if (!cursor || sent >= MAX_ROWS) ctrl.close();
    },
  });
  return new Response(body, { headers: { "Cache-Control": "private, no-store", "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "X-Content-Type-Options": "nosniff" } });
}

const once = (rows: (string | number)[][]) => async (): Promise<Chunk> => ({ rows, next: null });

/**
 * CSV for the R3 lists, scoped exactly like the pages: a family login gets only their own (or chosen child's) fee statement; staff get what their role and
 * branches allow (admins: statement of any student, remarks, wins; teachers: their own homework and remarks). Every export is audited.
 */
export async function GET(req: NextRequest) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const q = req.nextUrl.searchParams;
  const kind = q.get("kind");
  const db = await getDb();
  const ip = await clientIp();
  const log = (branchId: string | null, what: string) => audit(db, { userId: u.id, userName: u.name, branchId, action: "r3.export", entity: what, ip });
  if (kind === "ledger") {
    let studentId: string | null = null;
    let scope;
    if (u.role === "student" || u.role === "parent") {
      const kids = u.role === "parent" ? await parentChildren(db, u.id) : [];
      const remembered = u.role === "parent" ? (await cookies()).get(CHILD_COOKIE)?.value : undefined;
      const ctx = await viewerContext(db, u, kids.find((k) => k.studentId === remembered)?.studentId);
      if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
      studentId = ctx.studentId;
      scope = familyScopeOf(ctx, u.id);
    } else if (can(u.role, "fees.view")) {
      studentId = q.get("student");
      scope = scopeOf(u);
    } else return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: noStore });
    const s = studentId ? await studentStatement(db, scope, studentId) : null;
    if (!s) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
    await log(null, "fee_statement");
    return stream(["Date", "Entry", "Batch", "Charge", "Paid or credit", "Balance", "Receipt"], "fee-statement.csv", once(s.lines.map((l) => [l.date, l.label, l.batchName, rupeesCsv(l.debitPaise), rupeesCsv(l.creditPaise), rupeesCsv(l.balancePaise), l.receipt])));
  }
  if (u.role === "student" || u.role === "parent") return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: noStore });
  const scope = narrow(scopeOf(u), await selectedBranchId());
  if (kind === "homework" && can(u.role, "homework.manage")) {
    await log(scope.branchIds[0] ?? null, "homework");
    return stream(["Title", "Batch", "Subject", "Due on", "Done", "Enrolled", "Overdue", "Assigned by"], "homework.csv", async (cursor) => {
      const p = await listStaffHomework(db, scope, { cursor, size: MAX_EXPORT_PAGE });
      return { rows: p.rows.map((h) => [h.title, h.batchName, h.subject, h.dueOn, h.done, h.total, h.overdue ? "yes" : "no", h.createdByName]), next: p.next };
    });
  }
  if (kind === "remarks" && can(u.role, "remarks.view")) {
    await log(scope.branchIds[0] ?? null, "remarks");
    return stream(["Date", "Student", "Teacher", "Remark"], "remarks.csv", async (cursor) => {
      const p = await listRemarks(db, scope, { cursor, size: MAX_EXPORT_PAGE });
      return { rows: p.rows.map((r) => [r.createdAt.toISOString().slice(0, 10), r.studentName, r.teacherName, r.body]), next: p.next };
    });
  }
  if (kind === "wins" && can(u.role, "wins.manage")) {
    await log(scope.branchIds[0] ?? null, "wins");
    return stream(["Date", "Student", "Exam", "Result", "Branch", "Name shown", "Public"], "wins.csv", async (cursor) => {
      const p = await staffWins(db, scope, cursor, 50);
      return { rows: p.rows.map((w) => [w.createdAt.toISOString().slice(0, 10), w.studentName, w.exam, w.result, w.branchName, w.showName ? "yes" : "no", w.showPublic ? "yes" : "no"]), next: p.next };
    });
  }
  return NextResponse.json({ error: "Unknown export" }, { status: 400, headers: noStore });
}
