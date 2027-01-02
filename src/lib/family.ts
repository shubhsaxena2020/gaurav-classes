import { cookies } from "next/headers";
import { getDb } from "@/db";
import { familyViewer } from "@/server/access";
import { requirePath, type SessionUser } from "./auth";
import { getT } from "./locale";

export const CHILD_COOKIE = "gc_child";

/**
 * Everything a student or parent page needs, resolved through the one access gate: the signed-in student themselves, or
 * the linked child a parent has picked (never an id taken from the URL). `ctx` is null when there is nothing to show.
 */
export async function requireFamily(path: string) {
  const user: SessionUser = await requirePath(path);
  const db = await getDb();
  // A remembered child that is not (or no longer) linked to this parent is ignored: they see their own first child.
  const remembered = user.role === "parent" ? (await cookies()).get(CHILD_COOKIE)?.value : undefined;
  const [{ ctx, kids }, tr] = await Promise.all([familyViewer(db, user, remembered), getT()]);
  return { user, db, ctx, kids, ...tr };
}
