/**
 * WP-11 scheduled templates. A schedule stores a template NAME, never a plan: what an unattended run may do is fixed here, in code.
 * Every step is a read-only tool (counts and rates, no student rows). The plan is built at fire time from the slot day, so the date
 * windows are exact and a schedule row can never carry a hand-written step.
 */
import { addDaysIso } from "./recurrence";
import type { PlanStep } from "../runtime/state";

export const TEMPLATES = ["attendance_digest", "fees_digest", "attention_digest"] as const;
export type TemplateId = (typeof TEMPLATES)[number];
export const isTemplate = (v: unknown): v is TemplateId => (TEMPLATES as readonly unknown[]).includes(v);

export const TEMPLATE_INFO: Record<TemplateId, { label: string; blurb: string; purpose: string }> = {
  attendance_digest: { label: "Attendance digest", blurb: "Last week's attendance rate and how many students are on an absence streak, plus what needs attention.", purpose: "scheduled:attendance" },
  fees_digest: { label: "Fees digest", blurb: "Fees due, fees overdue and last week's collections.", purpose: "scheduled:fees" },
  attention_digest: { label: "Needs attention digest", blurb: "How many items are waiting in each attention list.", purpose: "scheduled:attention" },
};

const step = (id: string, name: string, title: string, args: unknown, estSeconds = 3): PlanStep => ({ id, name, title, args, estSeconds });

/** The plan for one slot. `slot` is the IST day the schedule is firing for; windows end the day before it. */
export function buildPlan(template: TemplateId, slot: string): PlanStep[] {
  const from = addDaysIso(slot, -7);
  const to = addDaysIso(slot, -1);
  switch (template) {
    case "attendance_digest":
      return [
        step("s1", "metric_class", "Attendance rate for last week", { metric: "attendance_rate", from, to }),
        step("s2", "metric_class", "Students on an absence streak", { metric: "absence_streaks" }),
        step("s3", "metric_needs_attention", "What needs attention", {}),
      ];
    case "fees_digest":
      return [
        step("s1", "metric_fees", "Fees due", { metric: "fees_due" }),
        step("s2", "metric_fees", "Fees overdue", { metric: "fees_overdue" }),
        step("s3", "metric_fees", "Collections for last week", { metric: "collections", from, to }),
      ];
    case "attention_digest":
      return [step("s1", "metric_needs_attention", "What needs attention", {})];
  }
}
