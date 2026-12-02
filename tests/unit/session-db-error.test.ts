import { describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";

vi.mock("@/db", () => ({
  getDb: async () => {
    throw new Error("connection reset");
  },
  isDemoMode: () => false,
}));

describe("a database failure is not a sign-out", () => {
  it("userFromToken throws on a database error instead of pretending the session is invalid", async () => {
    const { userFromToken, secret } = await import("@/server/session-user");
    const token = await new SignJWT({ role: "student", v: 1, sid: "00000000-0000-4000-8000-000000000001" }).setProtectedHeader({ alg: "HS256" }).setSubject("00000000-0000-4000-8000-000000000002").setIssuedAt().setExpirationTime("1h").sign(secret());
    await expect(userFromToken(token)).rejects.toThrow(/connection reset/);
  });
  it("a bad token is still just null", async () => {
    const { userFromToken } = await import("@/server/session-user");
    expect(await userFromToken("not.a.jwt")).toBeNull();
    expect(await userFromToken(undefined)).toBeNull();
  });
});
