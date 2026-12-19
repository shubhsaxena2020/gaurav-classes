/** R4a: student list order and the New badge data, staff-added strip, Supabase Storage backend (mocked fetch), chart data functions, link prefetch default. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, pageStudents, recentStaffAdded } from "@/server/students";
import { duesSummary } from "@/server/fees";
import { admissionsByMonth, attendanceSeries, batchFill, collectionsSeries, duesAgeing, parseRange, scoreDistribution } from "@/server/analytics";
import { supabaseConfig, supabaseStore } from "@/server/storage/supabase";
import { uploadStore } from "@/server/storage";
import { todayIST } from "@/lib/money";
import Link from "@/components/ui/link";

let db: DB;
const scopeFor = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);
let owner: Scope, gnAdmin: Scope, kpAdmin: Scope, teacher: Scope;
const input = (name: string, phone: string) => ({ branchId: DEMO_IDS.geeta, name, phone, guardianName: "", guardianPhone: "", className: "", school: "" });

beforeAll(async () => {
  db = await createTestDb("multi");
  [owner, gnAdmin, kpAdmin, teacher] = await Promise.all([DEMO_IDS.owner, DEMO_IDS.adminGeeta, DEMO_IDS.adminKalyanpur, DEMO_IDS.teacherMath].map(scopeFor));
}, 60_000);

describe("student list order", () => {
  const names = ["r4a sort cherry", "R4a Sort Banana", "r4a sort apple", "R4A Sort Date"];
  beforeAll(async () => {
    for (let i = 0; i < names.length; i++) {
      await createStudent(db, gnAdmin, input(names[i], `9${String(610000000 + i)}`));
      await new Promise((r) => setTimeout(r, 5));
    }
  });

  it("newest first is the default: the last student added is on page 1, first", async () => {
    const p = await pageStudents(db, gnAdmin, { q: "r4a sort" });
    expect(p.rows.map((r) => r.name)).toEqual(["R4A Sort Date", "r4a sort apple", "R4a Sort Banana", "r4a sort cherry"]);
    const all = await pageStudents(db, gnAdmin, {});
    expect(all.rows[0].name).toBe("R4A Sort Date");
  });

  it("A-Z ignores case (lowercase names are not pushed after every capital)", async () => {
    const p = await pageStudents(db, gnAdmin, { q: "r4a sort", sort: "az" });
    expect(p.rows.map((r) => r.name)).toEqual(["r4a sort apple", "R4a Sort Banana", "r4a sort cherry", "R4A Sort Date"]);
  });

  for (const sort of ["new", "az"] as const) {
    it(`keyset paging walks every row exactly once (${sort})`, async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await pageStudents(db, gnAdmin, { q: "r4a sort", sort, size: 1, cursor });
        seen.push(...page.rows.map((r) => r.id));
        if (!page.next) break;
        cursor = page.next;
      }
      expect(seen.length).toBe(4);
      expect(new Set(seen).size).toBe(4);
    });
  }

  it("exposes created_at so the page can mark students added in the last 24 h", async () => {
    const [r] = (await pageStudents(db, gnAdmin, { q: "r4a sort apple" })).rows;
    expect(Date.now() - r.createdAt.getTime()).toBeLessThan(24 * 3600 * 1000);
  });

  it("recentStaffAdded lists them for the right branch only", async () => {
    const mine = await recentStaffAdded(db, gnAdmin, 10);
    expect(mine.map((r) => r.name)).toContain("R4A Sort Date");
    expect(mine.length).toBeLessThanOrEqual(10);
    const other = await recentStaffAdded(db, kpAdmin, 10);
    expect(other.map((r) => r.name)).not.toContain("R4A Sort Date");
  });
});

describe("Supabase Storage backend", () => {
  const cfg = { url: "https://proj.supabase.co", serviceKey: "svc-key", bucket: "gaurav-docs" };
  const fetchMock = vi.fn();
  afterEach(() => fetchMock.mockReset());
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("reads config from env, default bucket name, null when a variable is missing", () => {
    expect(supabaseConfig({ SUPABASE_URL: "https://p.supabase.co/", SUPABASE_SERVICE_ROLE_KEY: "k" } as never)).toEqual({ url: "https://p.supabase.co", serviceKey: "k", bucket: "gaurav-docs" });
    expect(supabaseConfig({ SUPABASE_URL: "https://p.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", SUPABASE_STORAGE_BUCKET: "mine" } as never)?.bucket).toBe("mine");
    expect(supabaseConfig({ SUPABASE_URL: "https://p.supabase.co" } as never)).toBeNull();
    expect(supabaseConfig({} as never)).toBeNull();
  });

  it("creates a PRIVATE bucket once (idempotent), then uploads server-side with the service key", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { name: "gaurav-docs" })).mockResolvedValueOnce(json(200, { Key: "x" })).mockResolvedValueOnce(json(200, { Key: "y" }));
    const store = supabaseStore({ ...cfg, bucket: "b-once" }, fetchMock as never);
    await store.put("batch/b1/file one.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
    await store.put("batch/b1/two.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
    expect(fetchMock).toHaveBeenCalledTimes(3); // bucket once, two uploads
    const [bucketUrl, bucketInit] = fetchMock.mock.calls[0];
    expect(bucketUrl).toBe("https://proj.supabase.co/storage/v1/bucket");
    expect(JSON.parse(bucketInit.body)).toMatchObject({ id: "b-once", public: false });
    const [upUrl, upInit] = fetchMock.mock.calls[1];
    expect(upUrl).toBe("https://proj.supabase.co/storage/v1/object/b-once/batch/b1/file%20one.pdf");
    expect(upInit.headers.Authorization).toBe("Bearer svc-key");
    expect(upInit.headers["Content-Type"]).toBe("application/pdf");
  });

  it("treats 'already exists' on bucket creation as success", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" })).mockResolvedValueOnce(json(200, {}));
    await supabaseStore({ ...cfg, bucket: "b-exists" }, fetchMock as never).put("k.pdf", Buffer.from("x"), "application/pdf");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces a friendly error when the upload is refused, and when the bucket cannot be created", async () => {
    fetchMock.mockResolvedValueOnce(json(200, {})).mockResolvedValueOnce(json(500, { message: "boom" }));
    await expect(supabaseStore({ ...cfg, bucket: "b-fail" }, fetchMock as never).put("k.pdf", Buffer.from("x"), "application/pdf")).rejects.toThrow(/did not accept the upload/);
    fetchMock.mockResolvedValueOnce(json(500, { message: "nope" }));
    await expect(supabaseStore({ ...cfg, bucket: "b-fail2" }, fetchMock as never).put("k.pdf", Buffer.from("x"), "application/pdf")).rejects.toThrow(/not available/);
  });

  it("signs a short-lived URL for download (10 minutes), attachment adds a download name", async () => {
    fetchMock.mockImplementation(async () => json(200, { signedURL: "/object/sign/gaurav-docs/batch/b1/a.pdf?token=abc" }));
    const store = supabaseStore(cfg, fetchMock as never);
    const inline = await store.signedGetUrl("batch/b1/a.pdf", { userId: "u", disposition: "inline", filename: "a.pdf" });
    expect(inline).toBe("https://proj.supabase.co/storage/v1/object/sign/gaurav-docs/batch/b1/a.pdf?token=abc");
    const dl = await store.signedGetUrl("batch/b1/a.pdf", { userId: "u", disposition: "attachment", filename: "My doc.pdf" });
    expect(dl).toContain("&download=My%20doc.pdf");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://proj.supabase.co/storage/v1/object/sign/gaurav-docs/batch/b1/a.pdf");
    expect(JSON.parse(init.body)).toEqual({ expiresIn: 600 });
  });

  it("uploadStore picks Supabase when only the Supabase variables are set, R2 first when both are", () => {
    const keep = { ...process.env };
    try {
      for (const k of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) delete process.env[k];
      process.env.SUPABASE_URL = "https://proj.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
      expect(uploadStore().kind).toBe("supabase");
      Object.assign(process.env, { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET: "d" });
      expect(uploadStore().kind).toBe("r2");
    } finally {
      process.env = keep;
    }
  });
});

describe("chart data", () => {
  const today = todayIST();
  it("parseRange only accepts the four ranges", () => {
    expect([7, 30, 90, 365].map(parseRange)).toEqual([7, 30, 90, 365]);
    expect(parseRange("12")).toBe(30);
    expect(parseRange(undefined)).toBe(30);
  });

  it("collections: daily for 7/30/90, monthly (12 points) for 365, scoped by role", async () => {
    for (const r of [7, 30, 90] as const) {
      const c = await collectionsSeries(db, owner, { range: r, today });
      expect(c.granularity).toBe("day");
      expect(c.points).toHaveLength(r);
    }
    const y = await collectionsSeries(db, owner, { range: 365, today });
    expect(y.granularity).toBe("month");
    expect(y.points).toHaveLength(12);
    expect((await collectionsSeries(db, teacher, { range: 30, today })).points).toEqual([]);
    const all = (await collectionsSeries(db, owner, { range: 365, today })).points.reduce((a, p) => a + (p.value ?? 0), 0);
    const gn = (await collectionsSeries(db, gnAdmin, { range: 365, today })).points.reduce((a, p) => a + (p.value ?? 0), 0);
    const kp = (await collectionsSeries(db, kpAdmin, { range: 365, today })).points.reduce((a, p) => a + (p.value ?? 0), 0);
    expect(Math.round(gn + kp)).toBeLessThanOrEqual(Math.round(all) + 1);
    expect((await collectionsSeries(db, owner, { range: 365, today, branchId: DEMO_IDS.geeta })).points.reduce((a, p) => a + (p.value ?? 0), 0)).toBeCloseTo(gn, 0);
  });

  it("dues ageing adds up to the dues total shown on the dues screen", async () => {
    const b = await duesAgeing(db, owner, { today });
    expect(b.map((x) => x.key)).toEqual(["upcoming", "d30", "d60", "d90", "d90p"]);
    const sum = await duesSummary(db, owner, { today });
    expect(b.reduce((a, x) => a + x.paise, 0)).toBe(sum.balancePaise);
    expect(b.slice(1).reduce((a, x) => a + x.paise, 0)).toBe(sum.overduePaise);
    expect((await duesAgeing(db, teacher, { today })).every((x) => x.paise === 0)).toBe(true);
  });

  it("attendance, admissions, batch fill and score bands have the right shape and respect scope", async () => {
    const a = await attendanceSeries(db, owner, { range: 30, today });
    expect(a.points).toHaveLength(30);
    expect((await attendanceSeries(db, owner, { range: 365, today })).points).toHaveLength(12);
    const adm = await admissionsByMonth(db, gnAdmin, { today });
    expect(adm).toHaveLength(12);
    expect(adm[11].students).toBeGreaterThanOrEqual(4); // the four students created above (same month)
    expect(await admissionsByMonth(db, teacher, { today })).toEqual([]);
    const fill = await batchFill(db, gnAdmin);
    expect(fill.length).toBeGreaterThan(0);
    expect(fill.every((f) => f.percent >= 0 && f.capacity > 0)).toBe(true);
    const sorted = [...fill].sort((x, y) => y.percent - x.percent).map((f) => f.percent);
    expect(fill.map((f) => f.percent)).toEqual(sorted);
    const bands = await scoreDistribution(db, owner, { range: 365, today });
    expect(bands).toHaveLength(10);
    expect(bands.every((x) => x.students >= 0)).toBe(true);
    expect((await scoreDistribution(db, teacher, { range: 365, today })).every((x) => x.students === 0)).toBe(true);
  });
});

describe("links do not prefetch by default", () => {
  it("the app Link wrapper sets prefetch=false unless a caller asks for it", () => {
    expect((Link({ href: "/fees" }) as { props: { prefetch: unknown } }).props.prefetch).toBe(false);
    expect((Link({ href: "/fees", prefetch: true }) as { props: { prefetch: unknown } }).props.prefetch).toBe(true);
  });
});
