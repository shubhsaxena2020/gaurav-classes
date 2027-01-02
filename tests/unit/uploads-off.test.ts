import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ isDemoMode: () => false }));

describe("a site with a real database and no file store", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("says uploads are off in words a student understands", async () => {
    for (const name of ["R2_ACCOUNT_ID", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) vi.stubEnv(name, "");
    const { uploadStore, uploadsAvailable } = await import("@/server/storage");
    expect(uploadsAvailable()).toBe(false);
    expect(() => uploadStore()).toThrow("File uploads are not switched on here yet.");
  });
});
