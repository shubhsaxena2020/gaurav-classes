import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate } from "@/lib/money";
import { getStaffRequest } from "@/server/requests";
import { Flash, RequestSummary } from "@/components/request-views";
import { Button, Card } from "@/components/ui";

export const metadata: Metadata = { title: "Request" };
export const dynamic = "force-dynamic";

const textarea = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10";
const CODE_WORD: Record<string, string> = { present: "present", absent: "absent", late: "late", leave: "leave", medical: "medical leave" };

export default async function ApprovalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; error?: string }> }) {
  const user = await requirePath("/approvals");
  const { id } = await params;
  const sp = await searchParams;
  const r = await getStaffRequest(await getDb(), scopeOf(user), id);
  if (!r) notFound();
  const back = `/approvals/${r.id}`;
  return (
    <>
      <Link href="/approvals" prefetch={false} className="mb-4 inline-flex items-center gap-1 text-sm font-bold text-brand hover:underline">
        <ChevronLeft className="size-4" aria-hidden /> All requests
      </Link>
      <Flash notice={sp.notice} error={sp.error} />
      <Card className="p-5" data-testid="request-detail">
        <RequestSummary r={r} showRequester />
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold text-muted">Student</dt>
            <dd className="break-words font-semibold">
              {r.studentName}
              {r.className ? `, class ${r.className}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-muted">Branch</dt>
            <dd className="font-semibold">{r.branchName}</dd>
          </div>
          {r.kind === "correction" && (
            <>
              <div>
                <dt className="text-xs font-semibold text-muted">Class</dt>
                <dd className="font-semibold">
                  {r.batchName}, {r.sheetDate ? formatDate(r.sheetDate) : ""}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-muted">Marked now</dt>
                <dd className="font-semibold" data-testid="current-mark">
                  {CODE_WORD[r.currentCode ?? "present"]}
                </dd>
              </div>
            </>
          )}
        </dl>
        {r.kind === "leave" && r.status === "pending" && (
          <p className="mt-4 rounded-lg bg-brand-tint px-3 py-2 text-xs text-brand">
            Approving changes classes already marked absent in this range to {r.subtype === "medical" ? "medical leave" : "leave"}, leaves classes marked present or late as they are, and marks the student as on leave for classes that are not marked yet. Cancelled classes are not touched.
          </p>
        )}
        {r.canDecide ? (
          <form method="post" action="/api/requests/decide" className="mt-5 space-y-3" data-testid="decision-form">
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="back" value={back} />
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-foreground/80">{r.kind === "grievance" ? "Your reply (the family will read this)" : "Note (needed to reject)"}</span>
              <textarea name="note" rows={3} maxLength={1000} required={r.kind === "grievance"} className={textarea} />
            </label>
            <div className="flex flex-wrap gap-2">
              {r.kind === "grievance" ? (
                <Button type="submit" name="action" value="close">
                  Reply and close
                </Button>
              ) : (
                <>
                  <Button type="submit" name="action" value="approve">
                    {r.kind === "certificate" ? "Issue certificate" : "Approve"}
                  </Button>
                  <Button type="submit" name="action" value="reject" variant="danger" formNoValidate>
                    Reject
                  </Button>
                </>
              )}
            </div>
          </form>
        ) : (
          r.kind === "certificate" &&
          r.status === "approved" && (
            <p className="mt-4">
              <a href={`/api/requests/${r.id}/certificate`} target="_blank" rel="noopener" className="text-sm font-bold text-brand hover:underline" data-testid="open-certificate">
                Open the certificate to print
              </a>
            </p>
          )
        )}
      </Card>
    </>
  );
}
