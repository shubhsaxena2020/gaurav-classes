import { choice, unused } from "../optional";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { parentLinks, storeProducts, storeOrders, users } from "@/db/schema";
import { formatINR } from "@/lib/money";
import { digital, modeSchema } from "@/lib/store";
import { branchCond } from "../../../scope";
import { centre, saveProduct } from "../../../store-products";
import { changeOrder } from "../../../store-orders";
import { addKeyContact, removeKeyContact, saveBranchContact, staffContacts } from "../../../contacts";
import { linkParent, listParents, unlinkParent } from "../../../parents";
import type { ToolCtx } from "../tools";
import { action, Ask, branch, change, describe, money, need, pick, student, text } from "./base";

async function contact(c: ToolCtx, name?: string) {
  const b = await branch(c, name);
  return need(
    (await staffContacts(c.db, c.scope)).find((r) => r.branchId === b.id),
    "Which branch?",
  );
}
export const office = [
  action(
    "edit_product",
    "Change a product price or stock",
    "store.manage",
    z.strictObject({
      product: text,
      price: unused(money),
      mrp: unused(money),
      stock: unused(z.number().int().nonnegative()).describe("New stock in units, zero means keep existing. Use soldOut to clear stock."),
      soldOut: z.boolean().optional(),
    }),
    async (c, v) => {
      const b = await centre(c.db, c.scope);
      const p = pick(await c.db.select().from(storeProducts).where(eq(storeProducts.branchId, b.id)), v.product, (r) => r.name, "product");
      if (digital(p.kind) && (v.stock !== undefined || v.soldOut)) throw new Ask("Digital items have no stock count.");
      const next = {
        ...p,
        originalStock: p.stock,
        stock: v.soldOut ? 0 : v.stock ?? p.stock,
        price: v.price === undefined ? p.price : Math.round(v.price * 100),
        mrp: v.mrp === undefined ? p.mrp : Math.round(v.mrp * 100),
      };
      const show = (r: typeof p) => formatINR(r.price) + ", MRP " + formatINR(r.mrp) + ", " + r.stock + " in stock";
      if (show(next) === show(p)) throw new Ask("What new price or quantity?");
      return change(p.name, show(p), show(next), p, (db) => saveProduct(db, c.scope, next, c.ip));
    },
  ),
  action(
    "order_status",
    "Advance or cancel a store order",
    "store.manage",
    z.strictObject({
      order: text,
      status: z.enum(["Paid", "Ready", "Handed over", "Cancelled"]),
      mode: choice(modeSchema.options),
      reason: text.min(3).optional(),
      credit: z.boolean().optional(),
    }),
    async (c, v) => {
      const [o] = await c.db
        .select()
        .from(storeOrders)
        .where(and(eq(storeOrders.number, v.order), branchCond(c.scope, storeOrders.branchId)));
      if (!o) throw new Ask("What is the order number?");
      if (v.status === "Cancelled" && !v.reason) throw new Ask("Why should the order be cancelled?");
      const effect =
        v.status === "Paid"
          ? "Issue bill by " + (v.mode ?? o.mode)
          : v.status !== "Cancelled"
            ? ""
            : o.status === "New"
              ? "Return stock"
              : v.credit
                ? "Reverse bill to credit"
                : "Reverse bill and refund";
      return change(o.number + " · " + formatINR(o.total), o.status, [v.status, effect, v.reason].filter(Boolean).join(". "), o, (db) =>
        changeOrder(
          db,
          c.scope,
          o.id,
          v.status,
          { mode: v.mode, reason: v.reason, credit: v.credit, expectedStatus: o.status, expectedPaid: o.total },
          c.ip,
          c.now,
        ),
      );
    },
  ),
  action(
    "edit_contact",
    "Update branch contact details",
    "contacts.manage",
    z.strictObject({
      branch: text.optional(),
      officePhone: text.optional(),
      whatsapp: text.optional(),
      email: z.email().optional(),
      timings: text.optional(),
      mapUrl: z.url().optional(),
    }),
    async (c, { branch: name, ...v }) => {
      const card = await contact(c, name);
      const { officePhone, whatsapp, email, timings, mapUrl } = card;
      const old = { officePhone, whatsapp, email, timings, mapUrl },
        next = { ...old, ...v };
      return change(card.branchName, describe(old), describe(next), card, (db) =>
        saveBranchContact(db, c.scope, { branchId: card.branchId, ...next }, c.ip),
      );
    },
  ),
  action(
    "add_contact",
    "Add a key contact",
    "contacts.manage",
    z.strictObject({ branch: text.optional(), role: text, name: text, phone: text }),
    async (c, { branch: name, ...v }) => {
      const card = await contact(c, name);
      return change(card.branchName, "New contact", describe(v), card, (db) => addKeyContact(db, c.scope, { branchId: card.branchId, ...v }, c.ip));
    },
  ),
  action(
    "remove_contact",
    "Remove a key contact",
    "contacts.manage",
    z.strictObject({ branch: text.optional(), name: text }),
    async (c, v) => {
      const card = await contact(c, v.branch),
        r = pick(card.people, v.name, (x) => x.name, "contact");
      return change(card.branchName, r.name + " · " + r.role, "Removed", r, (db) => removeKeyContact(db, c.scope, r.id, c.ip));
    },
  ),
  action(
    "link_parent",
    "Link an existing parent account",
    "students.manage",
    z.strictObject({ student: text, parent: text }),
    async (c, v) => {
      const s = await student(c, v.student);
      const parents = await c.db
        .selectDistinct({ id: users.id, name: users.name, phone: users.phone })
        .from(users)
        .innerJoin(parentLinks, eq(parentLinks.parentUserId, users.id))
        .where(and(eq(parentLinks.branchId, s.branchId), isNull(users.deletedAt), eq(users.role, "parent")));
      const p = pick(parents, v.parent, (r) => r.name, "existing parent in this branch? For a new login open the student page");
      const links = await listParents(c.db, c.scope, s.id);
      if (links.some((l) => l.userId === p.id)) throw new Ask("Already linked. Which other parent?");
      return change(
        s.name,
        "No link",
        "Share student records with " + p.name + " · phone ending " + p.phone.slice(-4),
        [s, p, links],
        (db) => linkParent(db, c.scope, s.id, { name: p.name, phone: p.phone, password: "" }, c.ip),
        () => ({ undo: { action: "unlink_parent", values: { student: s.id, parent: p.id } } }),
      );
    },
  ),
  action(
    "unlink_parent",
    "Remove a parent link",
    "students.manage",
    z.strictObject({ student: text, parent: text }),
    async (c, v) => {
      const s = await student(c, v.student);
      const p = pick(
        (await listParents(c.db, c.scope, s.id)).map((r) => ({ ...r, id: r.userId })),
        v.parent,
        (r) => r.name,
        "linked parent",
      );
      return change(s.name, p.name + " · phone ending " + p.phone.slice(-4), "Unlinked. This parent loses access to this child's records. The account and other links remain. No alert sent.", [s, p], (db) => unlinkParent(db, c.scope, s.id, p.id, c.ip));
    },
  ),
];
