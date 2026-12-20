import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePage } from "@/lib/auth";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { Badge, Button, EmptyState, Field, Input, PageHeader, Panel, Select, SubmitButton, ActionForm } from "@/components/ui";
import { listSchedules, MAX_ACTIVE_PER_OWNER } from "@/server/harness/schedule/service";
import { describeRule } from "@/server/harness/schedule/recurrence";
import { TEMPLATES, TEMPLATE_INFO } from "@/server/harness/schedule/templates";
import { createScheduleAction, deleteScheduleAction, disableScheduleAction, pauseScheduleAction, resumeScheduleAction, runDueNowAction } from "@/actions/harness-schedules";

export const metadata: Metadata = { title: "Scheduled tasks" };
export const dynamic = "force-dynamic";

const REASON: Record<string, string> = {
  paused_by_owner: "You paused it.",
  disabled_by_owner: "You turned it off.",
  owner_denied: "Your account can no longer run it.",
  too_many_failures: "It failed several times in a row.",
  plan_blocked: "It was stopped for safety.",
};
const STATE: Record<string, { label: string; tone: "ok" | "bad" | "neutral" | "warn" }> = {
  completed: { label: "Done", tone: "ok" }, failed: { label: "Did not finish", tone: "bad" }, started: { label: "Working", tone: "warn" }, denied: { label: "Skipped", tone: "neutral" }, claimed: { label: "Starting", tone: "warn" },
};
const formatDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const SKIP: Record<string, string> = { over_budget: "monthly limit reached", plan_blocked: "stopped for safety" };

/** Scheduled tasks (WP-11): read-only digests that run by themselves on the daily tick. They never change data or send anything; each result lands in your inbox. */
export default async function SchedulesPage() {
  if (!harnessEnabled()) notFound();
  const user = await requirePage("assistant.use");
  const items = await listSchedules(await getDb(), user.id, user.role);
  return (
    <>
      <PageHeader
        title="Scheduled tasks"
        subtitle="Read-only summaries that run on their own once a day. They never change anything or send anything, and every result arrives in your inbox."
        actions={
          <ActionForm action={runDueNowAction}>
            <Button type="submit" variant="secondary">Run what is due now</Button>
          </ActionForm>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          {items.length === 0 ? (
            <EmptyState title="No scheduled tasks yet" body="Add one on the right. For example, a weekly attendance digest every Monday." />
          ) : (
            items.map((s) => (
              <Panel key={s.id} title={s.name} actions={<Badge tone={s.status === "active" ? "ok" : "warn"}>{s.status === "active" ? "On" : s.status === "paused" ? "Paused" : "Off"}</Badge>}>
                <p className="text-sm text-muted">
                  {TEMPLATE_INFO[s.template].label}. {describeRule(s.rule)}.
                  {s.nextSlot ? ` Next run: ${formatDate(s.nextSlot)}.` : ""}
                </p>
                {s.status !== "active" && s.pauseReason && <p className="mt-1 text-sm text-warn">{REASON[s.pauseReason] ?? "Paused."}</p>}
                {s.backoffUntil && s.status === "active" && <p className="mt-1 text-sm text-warn">Last run failed. It will try again after {formatDate(s.backoffUntil)}.</p>}
                {s.lastRun && (
                  <div className="mt-2 text-sm">
                    <span className="font-semibold">Last run ({formatDate(s.lastRun.slot)}): </span>
                    <Badge tone={(STATE[s.lastRun.state] ?? STATE.denied).tone}>{(STATE[s.lastRun.state] ?? STATE.denied).label}</Badge>
                    {s.lastRun.stopReason && SKIP[s.lastRun.stopReason] && <span className="ml-2 text-muted">{SKIP[s.lastRun.stopReason]}</span>}
                    <ul className="mt-1 list-disc pl-5 text-muted">
                      {((s.lastRun.summary as { steps?: { title: string; headline: string; state: string }[] } | null)?.steps ?? []).filter((x) => x.state === "done").map((x, i) => (
                        <li key={i}>{x.title}: {x.headline}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {s.status === "active" ? (
                    <ActionForm action={pauseScheduleAction} success="Paused">
                      <input type="hidden" name="id" value={s.id} />
                      <Button type="submit" variant="secondary" size="sm">Pause</Button>
                    </ActionForm>
                  ) : (
                    <ActionForm action={resumeScheduleAction} success="Turned on">
                      <input type="hidden" name="id" value={s.id} />
                      <Button type="submit" variant="secondary" size="sm">Turn on</Button>
                    </ActionForm>
                  )}
                  {s.status !== "disabled" && (
                    <ActionForm action={disableScheduleAction} success="Turned off">
                      <input type="hidden" name="id" value={s.id} />
                      <Button type="submit" variant="ghost" size="sm">Turn off</Button>
                    </ActionForm>
                  )}
                  <ActionForm action={deleteScheduleAction} success="Deleted" confirm={{ title: "Delete this scheduled task?", body: "Its history is removed too.", label: "Delete" }}>
                    <input type="hidden" name="id" value={s.id} />
                    <Button type="submit" variant="ghost" size="sm">Delete</Button>
                  </ActionForm>
                </div>
              </Panel>
            ))
          )}
        </div>
        <Panel title="New scheduled task">
          <ActionForm action={createScheduleAction} success="Scheduled" className="space-y-3">
            <Field label="Name">
              <Input name="name" required maxLength={80} placeholder="Monday attendance digest" />
            </Field>
            <Field label="What to summarise">
              <Select name="template" defaultValue={TEMPLATES[0]}>
                {TEMPLATES.map((t) => (
                  <option key={t} value={t}>{TEMPLATE_INFO[t].label}</option>
                ))}
              </Select>
            </Field>
            <Field label="How often">
              <Select name="freq" defaultValue="weekly">
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
              </Select>
            </Field>
            <Field label="Day of the week (weekly)">
              <Select name="weekday" defaultValue="1">
                {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((d, i) => (
                  <option key={d} value={i + 1}>{d}</option>
                ))}
              </Select>
            </Field>
            <Field label="Day of the month (monthly, 1 to 28)">
              <Input name="day" type="number" min={1} max={28} defaultValue={1} />
            </Field>
            <p className="text-xs text-muted">You can have up to {MAX_ACTIVE_PER_OWNER} scheduled tasks. The first run is the next matching day, never today.</p>
            <SubmitButton>Schedule it</SubmitButton>
          </ActionForm>
        </Panel>
      </div>
    </>
  );
}
