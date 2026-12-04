import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDate, formatINR, todayIST, isRealDate } from "@/lib/money";
import { listBranches } from "@/server/branches";
import { getCashDay, listCashCloses, PAYMENT_MODES } from "@/server/fees";
import { inScope } from "@/server/scope";
import { CloseCashForm, ReopenCashForm } from "@/components/fees-forms";
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Cash close" };
export const dynamic = "force-dynamic";

const DATE = { test: isRealDate };
const LABEL = { cash: "Cash", upi: "UPI", bank: "Bank", cheque: "Cheque" } as const;

export default async function ClosePage({ searchParams }: { searchParams: Promise<{ date?: string; branch?: string }> }) {
  const user = await requirePath("/fees");
  const sp = await searchParams;
  const scope = scopeOf(user);
  const db = await getDb();
  const today = todayIST();
  const date = sp.date && DATE.test(sp.date) && sp.date <= today ? sp.date : today;
  const branches = await listBranches(db, scope, { includeInactive: false });
  const picked = await selectedBranchId();
  const wanted = sp.branch ?? picked ?? "";
  const branch = branches.find((b) => b.id === wanted && inScope(scope, b.id)) ?? branches[0];
  if (!branch) return <EmptyState title="No branch available" />;
  const [day, closes] = await Promise.all([getCashDay(db, scope, branch.id, date), listCashCloses(db, scope, { branchId: branch.id, limit: 10 })]);
  const diff = day.close ? day.close.countedPaise - day.close.expectedPaise : 0;
  return (
    <>
      <PageHeader title="Daily cash close" subtitle="Count the drawer at the end of the day and compare it with what the books expect." />
      <form className="mb-6 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4">
        {branches.length > 1 && (
          <Field label="Branch">
            <Select name="branch" defaultValue={branch.id}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Date">
          <Input type="date" name="date" defaultValue={date} max={today} />
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold">
              {branch.name} &middot; {formatDate(date)}
            </h2>
            {day.close ? <Badge tone="ok">Closed</Badge> : <Badge tone="warn">Open</Badge>}
          </div>
          <dl className="mt-4 divide-y divide-line text-sm">
            {PAYMENT_MODES.map((m) => (
              <div key={m} className="flex items-center justify-between py-2.5">
                <dt className="font-semibold">{LABEL[m]} received</dt>
                <dd className="tabular font-bold">
                  {formatINR(day.byMode[m])}
                  {day.refundsByMode[m] > 0 && <span className="ml-2 text-xs font-semibold text-bad">- {formatINR(day.refundsByMode[m])} refunded</span>}
                </dd>
              </div>
            ))}
            <div className="flex items-center justify-between py-2.5">
              <dt className="font-bold">Total collected</dt>
              <dd className="tabular font-extrabold">{formatINR(day.totalCollectedPaise)}</dd>
            </div>
            <div className="flex items-center justify-between rounded-xl bg-brand-tint px-3 py-3">
              <dt className="font-bold text-brand">Cash expected in drawer</dt>
              <dd className="tabular text-xl font-extrabold text-brand">{formatINR(day.expectedCashPaise)}</dd>
            </div>
          </dl>
        </Card>
        <Card className="p-5">
          {day.close ? (
            <div>
              <h2 className="text-base font-bold">Day closed</h2>
              <p className="mt-1 text-sm text-muted">
                by {day.close.closedByName || "staff"}
              </p>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted">Expected</dt>
                  <dd className="tabular text-lg font-extrabold">{formatINR(day.close.expectedPaise)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Counted</dt>
                  <dd className="tabular text-lg font-extrabold">{formatINR(day.close.countedPaise)}</dd>
                </div>
              </dl>
              <p className={`mt-3 text-sm font-bold ${diff === 0 ? "text-ok" : "text-warn"}`}>{diff === 0 ? "Matched exactly." : diff > 0 ? `${formatINR(diff)} over.` : `${formatINR(-diff)} short.`}</p>
              {day.close.note && <p className="mt-2 text-sm text-muted">{day.close.note}</p>}
              {user.role === "super_admin" && <ReopenCashForm branchId={branch.id} date={date} />}
            </div>
          ) : (
            <div>
              <h2 className="mb-4 text-base font-bold">Close this day</h2>
              <CloseCashForm branchId={branch.id} date={date} expectedPaise={day.expectedCashPaise} />
            </div>
          )}
        </Card>
      </div>
      {closes.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-base font-bold">Recent closes</h2>
          <Card className="divide-y divide-line overflow-hidden">
            {closes.map((c) => {
              const d = c.countedPaise - c.expectedPaise;
              return (
                <Link key={c.id} href={`/fees/close?branch=${c.branchId}&date=${c.closeDate}`} prefetch={false} className="flex items-center gap-4 px-5 py-3 text-sm hover:bg-background/60">
                  <span className="w-28 font-semibold">{formatDate(c.closeDate)}</span>
                  <span className="tabular flex-1 text-muted">Expected {formatINR(c.expectedPaise)}</span>
                  <span className="tabular font-bold">Counted {formatINR(c.countedPaise)}</span>
                  <Badge tone={d === 0 ? "ok" : "warn"}>{d === 0 ? "Matched" : d > 0 ? `+${formatINR(d)}` : `-${formatINR(-d)}`}</Badge>
                </Link>
              );
            })}
          </Card>
        </>
      )}
    </>
  );
}
