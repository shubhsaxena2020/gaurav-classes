/** Shared fixtures for the WP-03 artifact tests (not a test file). Test rows use the PRODUCTION shapes: structured answers, marks in hundredths. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { extractText, getDocumentProxy } from "unpdf";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { newRunId } from "@/server/harness/core/ids";
import { loadAuthorityFromDb, type AuthorityFor } from "@/server/harness/artifacts/acl";
import { stageTestDocument, type ContentKind, type StagedManifest } from "@/server/harness/artifacts/stage";

// The artifact store is off unless HARNESS_ENABLED=1 (the harness is dormant by default); these suites exercise it switched on.
process.env.HARNESS_ENABLED = "1";
export const SQL_FILE = readFileSync(resolve(__dirname, "../../../drizzle/0027_h03_artifacts.sql"), "utf8");
export const ids = DEMO_IDS;
export const authorityFor: AuthorityFor = loadAuthorityFromDb;

export async function freshDb(): Promise<{ db: DB; loader: ReturnType<AuthorityFor> }> {
  const db = await createTestDb("multi");
  await (db as unknown as { $client: { exec(s: string): Promise<unknown> } }).$client.exec(SQL_FILE);
  return { db, loader: loadAuthorityFromDb(db) };
}

/** A batch teacherMath is assigned to (revocation tests use GnMaths10; everything else uses this one). */
export const STABLE_BATCH = DEMO_IDS.batchGnScience12;
export const REVOKE_BATCH = DEMO_IDS.batchGnMaths10;

/** `marks` is in WHOLE marks here and stored as hundredths, exactly as the test builder does. `answer` is option indexes or a numeric answer. */
export type SeedQ = { body: string; options?: string[]; answer: number[] | { value: number; tolerance: number }; explanation?: string; marks?: number; negative?: number; type?: "mcq_single" | "mcq_multi" | "numeric" };
export const DEFAULT_QS: SeedQ[] = [
  { body: "What is 12 x 12?", options: ["124", "144", "154", "164"], answer: [1], explanation: "12 x 12 = 144", marks: 2, negative: 0.5 },
  { body: "Solve 3x + 2 = 11.", answer: { value: 3, tolerance: 0 }, marks: 3, type: "numeric" },
];
/** Inserts a test (with question snapshots) on a batch and returns its id. */
export async function seedTest(db: DB, batchId: string = STABLE_BATCH, qs: SeedQ[] = DEFAULT_QS, title = "Class 10 Maths Unit Test"): Promise<string> {
  const { batches, tests, testQuestions } = await import("@/db/schema");
  const [b] = await db.select().from(batches).where(eq(batches.id, batchId));
  const [t] = await db.insert(tests).values({ branchId: b.branchId, batchId, title, status: "published", startsAt: new Date(), endsAt: new Date(Date.now() + 86400_000), durationMin: 30 }).returning();
  await db.insert(testQuestions).values(qs.map((q, i) => {
    const type = q.type ?? (Array.isArray(q.answer) ? "mcq_single" : "numeric");
    return { testId: t.id, branchId: b.branchId, ord: i + 1, type, body: q.body, options: q.options ?? [], answer: Array.isArray(q.answer) ? { options: q.answer } : q.answer, explanation: q.explanation ?? "", marks: Math.round((q.marks ?? 1) * 100), negative: Math.round((q.negative ?? 0) * 100) };
  }));
  return t.id;
}

export async function stage(db: DB, o: { actor?: string; contentKind?: ContentKind; heldPrivate?: boolean; ttlHours?: number; testId?: string; qs?: SeedQ[]; batch?: string } = {}): Promise<StagedManifest> {
  const actor = o.actor ?? DEMO_IDS.teacherMath;
  const authority = await loadAuthorityFromDb(db)(actor);
  if (!authority) throw new Error("no authority for " + actor);
  const testId = o.testId ?? (await seedTest(db, o.batch ?? STABLE_BATCH, o.qs));
  return stageTestDocument(db, { authority, runId: newRunId(), purpose: "paper_pack", testId, contentKind: o.contentKind ?? "paper", heldPrivate: o.heldPrivate ?? false, tainted: false, ttlHours: o.ttlHours });
}

export async function pdfText(bytes: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return { pages: text as string[], pageCount: pdf.numPages };
}
/** Every text run with its page and baseline y (points from the bottom). */
export async function pdfRuns(bytes: Buffer): Promise<{ page: number; str: string; y: number; x: number }[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const out: { page: number; str: string; y: number; x: number }[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    for (const it of tc.items as { str: string; transform: number[] }[]) if (it.str.trim()) out.push({ page: p, str: it.str, y: it.transform[5], x: it.transform[4] });
  }
  return out;
}
export const parseCsv = (s: string, sep = ","): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur.replace(/\r$/, "")); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  return rows;
};

/** Invariant: the retained counter always equals the bytes of rows that still hold a file (ready). */
export async function ledger(db: DB): Promise<{ retained: number; rows: number }> {
  const [g] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  const [r] = await db.select({ v: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` }).from(harnessArtifacts).where(inArray(harnessArtifacts.status, ["ready"]));
  return { retained: Number(g?.retainedBytes ?? 0), rows: Number(r.v) };
}
