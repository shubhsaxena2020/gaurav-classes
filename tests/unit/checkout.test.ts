import { expect, it, vi } from "vitest";
import { checkout } from "@/actions/store";

let user = "";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  clientIp: () => "shared-wifi",
  getUser: () => user ? { id: user, role: "student" } : null,
}));
vi.mock("@/lib/family", () => ({ requireFamily: () => ({ ctx: { studentId: user } }) }));
vi.mock("@/db", () => ({ getDb: vi.fn() }));
vi.mock("@/server/store-orders", async importOriginal => ({
  ...await importOriginal<typeof import("@/server/store-orders")>(),
  placeOrder: () => ({ number: "GC-SAMPLE" }),
}));

it("separates seven signed-in checkouts on one Wi-Fi and still caps guests", async () => {
  const submit = (viewer = user) => {
    const form = new FormData();
    const items = [{ id: crypto.randomUUID(), qty: 1, price: 100 }];
    for (const [key, value] of Object.entries({ viewer, token: crypto.randomUUID(), name: "Sample", phone: "9000000001", mode: "cash", items: JSON.stringify(items) }))
      form.set(key, value);
    return checkout({}, form);
  };
  for (let i = 0; i < 7; i++) {
    user = crypto.randomUUID();
    expect(await submit(), "Family " + (i + 1)).toMatchObject({ ok: true });
  }
  for (let i = 0; i < 5; i++) expect((await submit()).ok).toBe(true);
  expect((await submit()).error).toMatch(/Too many orders/);
  user = "";
  expect((await submit("wrong")).error).toMatch(/login changed/);
  for (let i = 0; i < 6; i++) expect((await submit()).ok).toBe(true);
  expect((await submit()).error).toMatch(/Too many orders/);
});
