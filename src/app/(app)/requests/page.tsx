import type { Metadata } from "next";
import { ChevronDown } from "lucide-react";
import { requireFamily } from "@/lib/family";
import { todayIST, addDays, formatDate } from "@/lib/money";
import { CERT_TYPES, CORRECTION_CODES, GRIEVANCE_CATEGORIES, REQUEST_BACK_DAYS, MAX_LEAVE_DAYS, correctableClasses, listMyRequests } from "@/server/requests";
import { ChildSwitcher } from "@/components/child-switcher";
import { Flash, RequestSummary } from "@/components/request-views";
import { Pager } from "@/components/pager";
import { Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

const textarea = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10";
const CODE_WORD: Record<string, string> = { present: "Present", absent: "Absent", late: "Late", leave: "Leave", medical: "Medical leave" };

function Panel({ id, title, hint, children }: { id: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-2xl border border-line bg-surface shadow-card" data-testid={`panel-${id}`}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-sm font-extrabold">{title}</span>
          <span className="block text-xs text-muted">{hint}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-line px-4 py-4">{children}</div>
    </details>
  );
}

/** Student and parent: send leave, correction, certificate and complaint requests, and follow them. Plain forms: no JavaScript is needed. */
export default async function RequestsPage({ searchParams }: { searchParams: Promise<{ after?: string; notice?: string; error?: string }> }) {
  const { user, db, ctx, kids, t } = await requireFamily("/requests");
  const { after, notice, error } = await searchParams;
  if (!ctx) return <EmptyState title={t("parent.noChild")} body={t("parent.noChildBody")} />;
  const today = todayIST();
  const [page, classes] = await Promise.all([listMyRequests(db, user.id, { cursor: after }), correctableClasses(db, ctx, today)]);
  const hidden = (
    <>
      <input type="hidden" name="child" value={ctx.studentId} />
      <input type="hidden" name="back" value="/requests" />
    </>
  );
  return (
    <>
      <ChildSwitcher kids={kids} selectedId={ctx.studentId} label={t("parent.child")} />
      <h1 className="text-2xl font-extrabold tracking-tight">Leave and requests</h1>
      <p className="mb-5 mt-1 break-words text-sm text-muted">
        {user.role === "parent" ? `For ${ctx.name}. ` : ""}Ask for leave, a corrected attendance mark or a certificate, or tell the centre about a problem. The reply arrives in your inbox.
      </p>
      <Flash notice={notice} error={error} />

      <div className="space-y-3">
        <Panel id="leave" title="Ask for leave" hint="Days off for an event or illness">
          <form method="post" action="/api/requests/create" className="space-y-3">
            <input type="hidden" name="kind" value="leave" />
            {hidden}
            <div className="grid grid-cols-2 gap-3">
              <Field label="First day">
                <Input type="date" name="from" required defaultValue={today} min={addDays(today, -REQUEST_BACK_DAYS)} />
              </Field>
              <Field label="Last day">
                <Input type="date" name="to" required defaultValue={today} />
              </Field>
            </div>
            <Field label="Type" hint="Medical leave is for illness or a doctor's advice. Both count as attended.">
              <Select name="leaveKind" defaultValue="leave">
                <option value="leave">Leave</option>
                <option value="medical">Medical leave</option>
              </Select>
            </Field>
            <Field label="Reason" hint={`Up to ${MAX_LEAVE_DAYS} days in one request.`}>
              <textarea name="reason" required minLength={3} maxLength={500} rows={3} className={textarea} />
            </Field>
            <Field label="Note for the teacher (optional)">
              <Input name="note" maxLength={500} />
            </Field>
            <Button type="submit">Send leave request</Button>
          </form>
        </Panel>

        <Panel id="correction" title="Correct an attendance mark" hint="A class you were marked wrongly for">
          {classes.length === 0 ? (
            <p className="text-sm text-muted">No marked classes in the last {REQUEST_BACK_DAYS} days.</p>
          ) : (
            <form method="post" action="/api/requests/create" className="space-y-3">
              <input type="hidden" name="kind" value="correction" />
              {hidden}
              <Field label="Class">
                <Select name="sheetId" required>
                  {classes.map((c) => (
                    <option key={c.sheetId} value={c.sheetId}>
                      {formatDate(c.date)}, {c.batchName}: marked {CODE_WORD[c.current].toLowerCase()}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="It should be">
                <Select name="to" defaultValue="present">
                  {CORRECTION_CODES.map((c) => (
                    <option key={c} value={c}>
                      {CODE_WORD[c]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Why">
                <textarea name="reason" required minLength={3} maxLength={500} rows={3} className={textarea} />
              </Field>
              <Button type="submit">Send correction request</Button>
            </form>
          )}
        </Panel>

        <Panel id="certificate" title="Ask for a certificate" hint="Bonafide, attendance or fee-paid">
          <form method="post" action="/api/requests/create" className="space-y-3">
            <input type="hidden" name="kind" value="certificate" />
            {hidden}
            <Field label="Certificate">
              <Select name="type" defaultValue="bonafide">
                {Object.entries(CERT_TYPES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="What is it for? (optional)">
              <Input name="purpose" maxLength={300} placeholder="Exam application, scholarship, bank" />
            </Field>
            <Button type="submit">Send certificate request</Button>
          </form>
        </Panel>

        <Panel id="grievance" title="Tell the centre about a problem" hint="A complaint or suggestion goes to the administrators only">
          <form method="post" action="/api/requests/create" className="space-y-3">
            <input type="hidden" name="kind" value="grievance" />
            {hidden}
            <Field label="About">
              <Select name="category" defaultValue="other">
                {Object.entries(GRIEVANCE_CATEGORIES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="What happened">
              <textarea name="text" required minLength={3} maxLength={1500} rows={5} className={textarea} />
            </Field>
            <Button type="submit">Send complaint</Button>
          </form>
        </Panel>
      </div>

      <h2 className="mb-3 mt-8 text-lg font-extrabold">Your requests</h2>
      {page.rows.length === 0 ? (
        <EmptyState title="Nothing sent yet" body="Requests you send show here with their status." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="my-requests">
          {page.rows.map((r) => (
            <article key={r.id} className="px-4 py-4" data-testid="my-request" data-status={r.status}>
              <RequestSummary r={r} showStudent={kids.length > 1} />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {r.status === "pending" && (
                  <form method="post" action="/api/requests/withdraw">
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="back" value="/requests" />
                    <button type="submit" className="min-h-10 rounded-lg border border-line px-3 text-sm font-bold text-bad hover:bg-bad-tint">
                      Withdraw
                    </button>
                  </form>
                )}
                {r.kind === "certificate" && r.status === "approved" && (
                  <a href={`/api/requests/${r.id}/certificate`} target="_blank" rel="noopener" className="inline-flex min-h-10 items-center text-sm font-bold text-brand hover:underline" data-testid="open-certificate">
                    Open certificate
                  </a>
                )}
              </div>
            </article>
          ))}
        </Card>
      )}
      <Pager path="/requests" after={after} next={page.next} />
    </>
  );
}
