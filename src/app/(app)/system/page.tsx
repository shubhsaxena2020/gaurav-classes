import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { RETENTION } from "@/server/retention";
import { systemOverview } from "@/server/system";
import { Badge, Button, Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "System" };
export const dynamic = "force-dynamic";

const mb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (s: string | null) => (s ? formatDateTime(new Date(s)) : "never");

/** The owner's view of the machinery: background jobs, push, and how much of the free 500 MB database is used. */
export default async function SystemPage({ searchParams }: { searchParams: Promise<{ ran?: string; failed?: string }> }) {
  await requirePath("/system");
  const { ran, failed } = await searchParams;
  const o = await systemOverview(await getDb());
  const pct = Math.min(100, (o.dbBytes / o.budgetBytes) * 100);
  const tone = pct >= 70 ? "bad" : pct >= 50 ? "warn" : "ok";
  const biggest = o.tables.slice(0, 12);
  return (
    <>
      <PageHeader
        title="System"
        subtitle="Background jobs, alerts and database size."
        actions={
          <form method="post" action="/api/system/run">
            <Button type="submit" variant="secondary" size="sm" data-testid="run-jobs">
              Run jobs now
            </Button>
          </form>
        }
      />
      {ran !== undefined && (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm" data-testid="run-result">
          Ran {ran} job{ran === "1" ? "" : "s"}{failed && failed !== "0" ? `, ${failed} did not finish and will be retried` : ""}.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-5" data-testid="db-size">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold">Database size</h2>
            <Badge tone={tone}>{pct.toFixed(1)}% of 500 MB</Badge>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-background" role="img" aria-label={`${pct.toFixed(1)} percent of the 500 MB budget used`}>
            <div className={`h-full ${tone === "bad" ? "bg-bad" : tone === "warn" ? "bg-warn" : "bg-brand"}`} style={{ width: `${Math.max(1, pct)}%` }} />
          </div>
          <p className="text-sm text-muted">
            {mb(o.dbBytes)} used of the {mb(o.budgetBytes)} free tier. Plan the upgrade (docs/PHASE-F.md) when this passes 70% (350 MB).
          </p>
        </Card>

        <Card className="space-y-2 p-5" data-testid="job-state">
          <h2 className="text-sm font-extrabold">Job queue</h2>
          <dl className="grid grid-cols-4 gap-2 text-center text-sm">
            {(["queued", "running", "done", "failed"] as const).map((k) => (
              <div key={k} className="rounded-lg bg-background p-2">
                <dt className="text-xs font-semibold capitalize text-muted">{k}</dt>
                <dd className={`text-lg font-extrabold ${k === "failed" && o.jobs.failed > 0 ? "text-bad" : ""}`} data-testid={`jobs-${k}`}>
                  {o.jobs[k]}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted">
            {o.overdueSeconds > 0 ? `The oldest waiting job is ${Math.ceil(o.overdueSeconds / 60)} min overdue. ` : "Nothing is overdue. "}
            Last clean-up: {when(o.lastRetention?.finishedAt ?? null)}
            {o.lastRetention?.result ? ` (removed ${Object.values(o.lastRetention.result).reduce((a, b) => a + b, 0)} rows)` : ""}.
          </p>
          {o.failedJobs.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line text-xs" data-testid="failed-jobs">
              {o.failedJobs.map((j) => (
                <li key={j.id} className="px-3 py-2">
                  <span className="font-bold">{j.kind}</span> after {j.attempts} tries ({when(j.finishedAt)}): <span className="text-muted">{j.lastError || "no message"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="space-y-2 p-5" data-testid="push-state">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold">Phone alerts (web push)</h2>
            <Badge tone={o.pushEnabled ? "ok" : "neutral"}>{o.pushEnabled ? "On" : "Off"}</Badge>
          </div>
          {o.pushEnabled ? (
            <p className="text-sm text-muted">
              {o.push.devices} device{o.push.devices === 1 ? "" : "s"} signed up. Sent {o.push.sent}, waiting {o.push.pending}, given up {o.push.failed} (the last {RETENTION.pushDeliveryDays} days).
            </p>
          ) : (
            <p className="text-sm text-muted">Off until the three VAPID settings are added to the project (steps in docs/PHASE-F.md). Everything else works without it.</p>
          )}
        </Card>

        <Card className="overflow-hidden" data-testid="table-sizes">
          <h2 className="px-5 pt-5 text-sm font-extrabold">Biggest tables</h2>
          <table className="mt-2 w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="px-5 py-1">Table</th>
                <th className="px-2 py-1 text-right">Rows</th>
                <th className="px-5 py-1 text-right">Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {biggest.map((t) => (
                <tr key={t.name}>
                  <td className="px-5 py-1.5 font-mono text-xs">{t.name}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{t.rows >= 1 ? t.rows.toLocaleString("en-IN") : "-"}</td>
                  <td className="px-5 py-1.5 text-right tabular-nums">{mb(t.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <Card className="mt-4 overflow-hidden" data-testid="retention-rules">
        <h2 className="px-5 pt-5 text-sm font-extrabold">What is cleaned up, and what never is</h2>
        <ul className="divide-y divide-line text-sm">
          {o.retention.map((r) => (
            <li key={r.table} className="grid gap-1 px-5 py-2 sm:grid-cols-[14rem_1fr]">
              <span className="font-mono text-xs">{r.table}</span>
              <span className="text-muted">{r.rule}</span>
            </li>
          ))}
          <li className="px-5 py-2 text-muted">Never removed: payments, refunds, fee plans and instalments, cash closes, students, enrolments, attendance, the timetable and its changes, announcements, tests and results.</li>
        </ul>
      </Card>
    </>
  );
}
