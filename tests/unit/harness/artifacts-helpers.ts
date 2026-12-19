/** Shared fixtures for the WP-03 artifact tests (not a test file). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { extractText, getDocumentProxy } from "unpdf";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { newRunId } from "@/server/harness/core/ids";
import type { AuthorityLoader } from "@/server/harness/core/contract";
import type { DocSpec } from "@/server/harness/artifacts/docspec";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import { stageManifest, type ContentKind, type SourcePerm, type StagedManifest } from "@/server/harness/artifacts/stage";

export const SQL_FILE = readFileSync(resolve(__dirname, "../../../drizzle/harness/h03_artifacts.sql"), "utf8");
export const ids = DEMO_IDS;

export async function freshDb(): Promise<{ db: DB; loader: AuthorityLoader }> {
  const db = await createTestDb("multi");
  await (db as unknown as { $client: { exec(s: string): Promise<unknown> } }).$client.exec(SQL_FILE);
  return { db, loader: loadAuthorityFromDb(db) };
}

export const demoSpec = (): DocSpec => ({
  v: 1,
  title: "Class 10 Maths Unit Test",
  subtitle: "Algebra and Geometry",
  footer: "Gaurav Classes",
  confidentiality: "Internal. Do not forward.",
  blocks: [
    { type: "heading", level: 1, text: "Section A" },
    { type: "paragraph", text: "Answer every question. Show your working." },
    { type: "list", ordered: true, items: ["Read the paper", "Write neatly"] },
    { type: "question", kind: "mcq", text: "What is 12 x 12?", options: ["124", "144", "154", "164"], key: "B", solution: "12 x 12 = 144", marks: 2 },
    { type: "question", kind: "numeric", text: "Solve 3x + 2 = 11.", options: [], key: "3", marks: 3 },
    { type: "math", latex: "x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}" },
    { type: "table", caption: "Marks scheme", columns: ["Section", "Marks"], rows: [["A", 20], ["B", 30], ["=cmd|' /C calc'!A0", "=1+1"]] },
    { type: "chart", kind: "bar", title: "Class average", labels: ["Test 1", "Test 2"], series: [{ name: "Maths", values: [62, 71] }] },
  ],
});

/** A batch teacherMath is assigned to (revocation tests use GnMaths10; everything else uses this one). */
export const STABLE_BATCH = DEMO_IDS.batchGnScience12;
export const REVOKE_BATCH = DEMO_IDS.batchGnMaths10;

export async function stage(db: DB, loader: AuthorityLoader, o: {
  actor?: string; contentKind?: ContentKind; perm?: SourcePerm; rights?: { kind: "batch" | "branch"; id: string }[]; extra?: string[]; heldPrivate?: boolean; ttlHours?: number;
} = {}): Promise<StagedManifest> {
  void db;
  const actor = o.actor ?? DEMO_IDS.teacherMath;
  const authority = await loader(actor);
  if (!authority) throw new Error("no authority for " + actor);
  return stageManifest(db, {
    authority, loadAuthority: loader, runId: newRunId(), purpose: "paper_pack", contentKind: o.contentKind ?? "report",
    source: { perm: o.perm ?? "tests.manage", rights: o.rights ?? [{ kind: "batch", id: STABLE_BATCH }] },
    heldPrivate: o.heldPrivate ?? false, tainted: false, extraAudience: o.extra, ttlHours: o.ttlHours,
  });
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

/** Invariant: the retained counter always equals the bytes of rows that still hold an object (reserved, ready, purge_pending). */
export async function ledger(db: DB): Promise<{ retained: number; rows: number }> {
  const [g] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  const [r] = await db.select({ v: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` }).from(harnessArtifacts).where(inArray(harnessArtifacts.status, ["reserved", "ready", "purge_pending"]));
  return { retained: Number(g?.retainedBytes ?? 0), rows: Number(r.v) };
}
