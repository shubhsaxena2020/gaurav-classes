import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { narrow } from "@/server/scope";
import { KIND_LABEL, listApprovalQueue, pendingRequestCount, type RequestKind } from "@/server/requests";
import { Flash, RequestSummary } from "@/components/request-views";
import { Pager } from "@/components/pager";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

const KINDS = Object.keys(KIND_LABEL) as RequestKind[];

/** The approval inbox: leave and attendance corrections (teachers of the class, admins, owner), certificates and complaints (admins, owner). */
export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ status?: string; kind?: string; after?: string; notice?: string; error?: string }> }) {
  const user = await requirePath("/approvals");
  const sp = await searchParams;
  const status = sp.status === "decided" ? "decided" : "pending";
  const kind = KINDS.find((k) => k === sp.kind) ?? null;
  const db = await getDb();
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const [page, pending] = await Promise.all([listApprovalQueue(db, scope, { status, kind, cursor: sp.after }), pendingRequestCount(db, scope)]);
  const href = (over: { status?: string; kind?: string | null }) => {
    const q = new URLSearchParams();
    const st = over.status ?? status;
    const kd = over.kind === undefined ? kind : over.kind;
    if (st !== "pending") q.set("status", st);
    if (kd) q.set("kind", kd);
    return q.size ? `/approvals?${q}` : "/approvals";
  };
  const pill = (active: boolean) => cn("inline-flex min-h-9 items-center rounded-full border px-3 text-sm font-bold", active ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted hover:text-foreground");
  return (
    <>
      <PageHeader title="Requests" subtitle={pending > 0 ? `${pending >= 100 ? "99+" : pending} waiting for a decision` : "Nothing is waiting."} />
      <Flash notice={sp.notice} error={sp.error} />
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Show">
        <Link href={href({ status: "pending" })} prefetch={false} className={pill(status === "pending")} aria-current={status === "pending" ? "page" : undefined}>
          Waiting
        </Link>
        <Link href={href({ status: "decided" })} prefetch={false} className={pill(status === "decided")} aria-current={status === "decided" ? "page" : undefined}>
          Decided
        </Link>
      </div>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Kind">
        <Link href={href({ kind: null })} prefetch={false} className={pill(!kind)}>
          All kinds
        </Link>
        {KINDS.filter((k) => user.role !== "teacher" || k === "leave" || k === "correction").map((k) => (
          <Link key={k} href={href({ kind: k })} prefetch={false} className={pill(kind === k)}>
            {KIND_LABEL[k]}
          </Link>
        ))}
      </div>
      {page.rows.length === 0 ? (
        <EmptyState title={status === "pending" ? "Nothing waiting" : "Nothing decided yet"} body="Leave, attendance corrections, certificates and complaints from students and parents show up here." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="approval-list">
          {page.rows.map((r) => (
            <article key={r.id} className="flex items-start justify-between gap-3 px-4 py-4" data-testid="approval-item">
              <RequestSummary r={r} showRequester />
              <Link href={`/approvals/${r.id}`} prefetch={false} className="shrink-0 rounded-lg border border-line px-3 py-2 text-sm font-bold text-brand hover:bg-brand-tint">
                {r.status === "pending" ? "Review" : "Open"}
              </Link>
            </article>
          ))}
        </Card>
      )}
      <Pager path="/approvals" params={{ status: status === "pending" ? undefined : status, kind: kind ?? undefined }} after={sp.after} next={page.next} />
    </>
  );
}
