import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { nowMs } from "@/lib/money";
import { Plus, Search } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { pageStudents } from "@/server/students";
import { inScope } from "@/server/scope";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Students" };
export const dynamic = "force-dynamic";

export default async function StudentsPage({ searchParams }: { searchParams: Promise<{ q?: string; all?: string; after?: string; sort?: string }> }) {
  const user = await requirePath("/students");
  const { q = "", all, after, sort: sortRaw } = await searchParams;
  const sort = sortRaw === "az" ? "az" : "new";
  const scope = scopeOf(user);
  const picked = await selectedBranchId();
  const branchId = picked && inScope(scope, picked) ? picked : undefined;
  const { rows, next } = await pageStudents(await getDb(), scope, { q, branchId, includeInactive: all === "1", cursor: after, sort });
  const manage = can(user.role, "students.manage");
  const now = nowMs();
  return (
    <>
      <PageHeader
        title="Students"
        subtitle="Everyone enrolled or on file. Search by name or phone number."
        actions={
          manage && (
            <LinkButton href="/students/new">
              <Plus className="size-4" aria-hidden /> Add student
            </LinkButton>
          )
        }
      />
      <form className="mb-4 flex flex-wrap gap-2" role="search">
        <div className="relative min-w-0 flex-1 sm:max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search name or phone" aria-label="Search students" className="h-11 pl-9" />
        </div>
        {sort === "az" && <input type="hidden" name="sort" value="az" />}
        {all === "1" && <input type="hidden" name="all" value="1" />}
        <Button type="submit" variant="secondary" className="h-11">
          Search
        </Button>
        <LinkButton href={`/students?${new URLSearchParams({ ...(q ? { q } : {}), ...(all === "1" ? { all: "1" } : {}), ...(sort === "new" ? { sort: "az" } : {}) }).toString()}`} variant="ghost" className="h-11" data-testid="sort-toggle">
          {sort === "new" ? "Sorted: newest first. Switch to A-Z" : "Sorted: A-Z. Switch to newest first"}
        </LinkButton>
        {all === "1" ? (
          <LinkButton href={`/students?${new URLSearchParams({ ...(q ? { q } : {}), ...(sort === "az" ? { sort: "az" } : {}) }).toString()}`} variant="ghost" className="h-11">
            Hide inactive
          </LinkButton>
        ) : (
          <LinkButton href={`/students?${new URLSearchParams({ all: "1", ...(q ? { q } : {}), ...(sort === "az" ? { sort: "az" } : {}) }).toString()}`} variant="ghost" className="h-11">
            Show inactive
          </LinkButton>
        )}
      </form>
      {!rows.length ? (
        <EmptyState title={q ? "No student matches that search" : "No students in this view"} body={q ? "Check the spelling or try the phone number." : "Add a student or approve an admission request."} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {rows.map((s) => (
            <Link key={s.id} href={`/students/${s.id}`} prefetch={false} className="flex items-center gap-4 px-4 py-3.5 hover:bg-background/60 sm:px-5">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-tint text-sm font-extrabold text-brand" aria-hidden>
                {s.name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((p) => p[0])
                  .join("")
                  .toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate font-bold">
                  <span className="truncate">{s.name}</span>
                  {now - s.createdAt.getTime() < 24 * 3600 * 1000 && <Badge tone="brand" className="shrink-0" data-testid="new-badge">New</Badge>}
                </p>
                <p className="tabular truncate text-xs text-muted">
                  {s.phone}
                  {s.className ? ` · Class ${s.className}` : ""}
                  {s.school ? ` · ${s.school}` : ""}
                </p>
              </div>
              <p className="hidden text-xs font-semibold text-muted sm:block">{s.branchName}</p>
              <Badge tone={!s.active ? "neutral" : s.activeEnrolments ? "ok" : "warn"} className="shrink-0">
                {!s.active ? "Inactive" : s.activeEnrolments ? `${s.activeEnrolments} batch${s.activeEnrolments > 1 ? "es" : ""}` : "Not enrolled"}
              </Badge>
            </Link>
          ))}
        </Card>
      )}
      <Pager path="/students" params={{ q: q || undefined, all: all === "1" ? "1" : undefined, sort: sort === "az" ? "az" : undefined }} after={after} next={next} />
    </>
  );
}
