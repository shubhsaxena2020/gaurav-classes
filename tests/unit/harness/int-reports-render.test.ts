import { beforeAll, describe, expect, it } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import { createTestDb, type DB } from "@/db";
import { attendanceReport, collectionReport, toDocSpec } from "@/server/harness/analysis/reports";
import type { MetricEnv } from "@/server/harness/analysis/types";
import { parseDocSpec } from "@/server/harness/artifacts/docspec";
import { renderDocSpec } from "@/server/harness/artifacts/render";
import { ID, TODAY, applyH05Migration, seedFixture } from "./h05-fixture";

// Integration seam: h05 report data -> h03 DocSpec -> h03 renderers. This only proves the deferred report pipeline stays sound; report delivery is not part of Release 1.
let db: DB;
const env = (): MetricEnv => ({ db, principal: { userId: ID.owner, role: "super_admin", active: true, branchIds: [], all: true }, today: TODAY });

beforeAll(async () => {
  db = await createTestDb(false);
  await applyH05Migration(db);
  await seedFixture(db);
}, 280_000);

const pdfText = async (bytes: Buffer) => {
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true });
  return text;
};

describe("h05 reports render through h03", () => {
  it("collection report: validates as DocSpec, renders to PDF with its figures, and to CSV", async () => {
    const r = await collectionReport(env(), { month: "2026-12" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const spec = toDocSpec(r.value);
    expect(() => parseDocSpec(spec)).not.toThrow();
    const pdf = await renderDocSpec(spec, "pdf", "teacher", { marking: "Gaurav Classes. Internal." });
    expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const text = await pdfText(pdf.bytes);
    expect(text).toContain("Fee collections, 2026-12");
    expect(text).toContain("By mode (net)");
    expect(text).toContain("2026-12-05");
    expect(text).toContain("Source:");
    const csv = (await renderDocSpec(spec, "csv", "teacher", { marking: "Gaurav Classes. Internal." })).bytes.toString("utf8");
    expect(csv).toContain("2026-12-05");
  });

  it("attendance report: renders to PDF with its batch table", async () => {
    const r = await attendanceReport(env(), { month: "2026-12" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const spec = toDocSpec(r.value);
    expect(() => parseDocSpec(spec)).not.toThrow();
    const text = await pdfText((await renderDocSpec(spec, "pdf", "teacher", { marking: "Gaurav Classes. Internal." })).bytes);
    expect(text).toContain("Attendance, 2026-12");
    expect(text).toContain("Math 10");
    expect(text).toContain("Physics 10");
    expect(text).toContain("70.6%");
  });
});
