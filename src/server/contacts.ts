import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, branchContacts, branchKeyContacts } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { noNul } from "@/lib/utils";
import { isUuid } from "./access";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, type Scope } from "./scope";

export type KeyContact = { id: string; role: string; name: string; phone: string };
export type ContactCard = { branchId: string; branchName: string; address: string; branchPhone: string; officePhone: string; whatsapp: string; email: string; timings: string; mapUrl: string; people: KeyContact[] };

async function cards(db: DB, where: ReturnType<typeof and>): Promise<ContactCard[]> {
  const brs = await db.select().from(branches).leftJoin(branchContacts, eq(branchContacts.branchId, branches.id)).where(and(isNull(branches.deletedAt), eq(branches.active, true), where)).orderBy(asc(branches.name)).limit(50);
  if (!brs.length) return [];
  const people = await db.select().from(branchKeyContacts).where(inArray(branchKeyContacts.branchId, brs.map((b) => b.branches.id))).orderBy(asc(branchKeyContacts.position), asc(branchKeyContacts.createdAt));
  return brs.map(({ branches: b, branch_contacts: c }) => ({
    branchId: b.id,
    branchName: b.name,
    address: b.address,
    branchPhone: b.phone,
    officePhone: c?.officePhone ?? "",
    whatsapp: c?.whatsapp ?? "",
    email: c?.email ?? "",
    timings: c?.timings ?? "",
    mapUrl: c?.mapUrl ?? "",
    people: people.filter((p) => p.branchId === b.id).map((p) => ({ id: p.id, role: p.role, name: p.name, phone: p.phone })),
  }));
}

/** Contact cards for staff: the branches the caller works in. */
export const staffContacts = (db: DB, scope: Scope) => cards(db, branchCond(scope, branches.id));
/** The contact card of the branch a student belongs to (the ctx comes from viewerContext). */
export const familyContacts = (db: DB, branchId: string) => cards(db, eq(branches.id, branchId));

const clean = (s: string, max: number) => noNul(s).trim().slice(0, max);
const phoneOrEmpty = (raw: string, what: string) => {
  const t = raw.trim();
  if (!t) return "";
  const p = normalizePhone(t);
  if (!p) throw new UserError(`Enter a valid 10-digit mobile number for ${what}.`);
  return p;
};
const isAdmin = (s: Scope) => s.role === "super_admin" || s.role === "branch_admin";

export type ContactInput = { branchId: string; officePhone: string; whatsapp: string; email: string; timings: string; mapUrl: string };

export async function saveBranchContact(db: DB, scope: Scope, input: ContactInput, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(input.branchId)) throw new UserError("Pick a branch.");
  await assertLiveBranch(db, scope, input.branchId);
  const email = clean(input.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Enter a valid e-mail address.");
  const mapUrl = clean(input.mapUrl, 400);
  if (mapUrl && !/^https:\/\/[^\s]+$/i.test(mapUrl)) throw new UserError("The map link must start with https://");
  const v = { officePhone: phoneOrEmpty(input.officePhone, "the office phone"), whatsapp: phoneOrEmpty(input.whatsapp, "WhatsApp"), email, timings: clean(input.timings, 200), mapUrl };
  await db.insert(branchContacts).values({ branchId: input.branchId, ...v, updatedBy: scope.userId }).onConflictDoUpdate({ target: branchContacts.branchId, set: { ...v, updatedBy: scope.userId, updatedAt: new Date() } });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "contact.save", entity: "branch", entityId: input.branchId, ip });
}

export async function addKeyContact(db: DB, scope: Scope, input: { branchId: string; role: string; name: string; phone: string }, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(input.branchId)) throw new UserError("Pick a branch.");
  await assertLiveBranch(db, scope, input.branchId);
  const role = clean(input.role, 40);
  const name = clean(input.name, 80);
  if (role.length < 2) throw new UserError("Enter the role, for example Front desk.");
  if (name.length < 2) throw new UserError("Enter a name.");
  const phone = phoneOrEmpty(input.phone, name);
  const [row] = await db.insert(branchKeyContacts).values({ branchId: input.branchId, role, name, phone }).returning({ id: branchKeyContacts.id });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "contact.person.add", entity: "branch_key_contact", entityId: row.id, ip });
}

export async function removeKeyContact(db: DB, scope: Scope, id: string, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(id)) throw new UserError("Contact not found.");
  const [c] = await db.select().from(branchKeyContacts).where(eq(branchKeyContacts.id, id));
  if (!c) throw new UserError("Contact not found.");
  assertBranch(scope, c.branchId);
  await db.delete(branchKeyContacts).where(eq(branchKeyContacts.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: c.branchId, action: "contact.person.remove", entity: "branch_key_contact", entityId: id, ip });
}
