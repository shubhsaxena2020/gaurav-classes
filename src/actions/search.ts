"use server";

import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { pageBatches } from "@/server/academic";
import { pageStudents } from "@/server/students";
import { searchText } from "@/server/paging";

export type SearchHit = { kind: "student" | "batch"; id: string; title: string; sub: string; href: string };

/** Command palette lookup: up to 5 students and 5 batches by name or phone, only inside the caller's branches and permissions. */
export async function paletteSearchAction(raw: string): Promise<SearchHit[]> {
  const u = await getUser();
  if (!u) return [];
  const { q } = searchText(raw);
  if (!q || q.length < 2) return [];
  const db = await getDb();
  const scope = scopeOf(u);
  const [stu, bat] = await Promise.all([
    can(u.role, "students.view") ? pageStudents(db, scope, { q, size: 5, sort: "az" }) : null,
    can(u.role, "batches.view") ? pageBatches(db, scope, { q, size: 5 }) : null,
  ]);
  return [
    ...(stu?.rows ?? []).map((s) => ({ kind: "student" as const, id: s.id, title: s.name, sub: `${s.phone} · ${s.branchName}`, href: `/students/${s.id}` })),
    ...(bat?.rows ?? []).map((b) => ({ kind: "batch" as const, id: b.id, title: b.name, sub: `${b.programmeName} · ${b.branchName}`, href: `/batches/${b.id}` })),
  ];
}
