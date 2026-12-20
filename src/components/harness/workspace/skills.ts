/**
 * Release 1 skill forms for the workspace launcher (plan A.5, WP-09 "skill-form launcher"). A skill is DATA: a typed form whose
 * validated values compile to a run plan. Nothing here calls a model or reads private records. Visibility is by the same
 * permission the matching page already uses, so a teacher never sees the fee skills. The server action re-checks it on launch.
 * Pure and client-safe (no DB, no env).
 */
import { z } from "zod";
import { can, type Permission, type Role } from "@/lib/permissions";

export type SelectField = { kind: "select"; id: string; label: string; options: { value: string; label: string }[]; default: string; hint?: string };
export type NumberField = { kind: "number"; id: string; label: string; min: number; max: number; default: number; hint?: string };
export type FieldDef = SelectField | NumberField;
export type PlanStepInput = { id: string; name: string; title: string; estSeconds: number; args?: unknown };

export type SkillDef = {
  id: string;
  title: string;
  blurb: string;
  /** The existing permission that guards the matching page. */
  perm: Permission;
  /** What the run is allowed to do; shown on the card so nobody is surprised. */
  effect: "read" | "write";
  fields: FieldDef[];
  /** `only` keeps a step out of the plan unless the named form field holds one of the listed values (declarative, so it can cross to the client). */
  steps: { id: string; title: string; estSeconds: number; only?: { field: string; in: string[] } }[];
};

const period: SelectField = { kind: "select", id: "period", label: "Period", default: "this_month", options: [{ value: "this_month", label: "This month" }, { value: "last_month", label: "Last month" }, { value: "last_7_days", label: "Last 7 days" }] };

export const SKILLS: readonly SkillDef[] = [
  {
    id: "weekly_test",
    title: "Weekly test paper",
    blurb: "Draft a weekly test with an answer key. You check a preview before anything is saved.",
    perm: "tests.manage",
    effect: "write",
    fields: [
      { kind: "select", id: "subject", label: "Subject", default: "maths", options: [{ value: "maths", label: "Maths" }, { value: "reasoning", label: "Reasoning" }, { value: "english", label: "English" }, { value: "gk", label: "General knowledge" }] },
      { kind: "number", id: "questions", label: "Number of questions", min: 5, max: 40, default: 20, hint: "5 to 40" },
      { kind: "select", id: "level", label: "Difficulty", default: "mixed", options: [{ value: "easy", label: "Easy" }, { value: "mixed", label: "Mixed" }, { value: "hard", label: "Hard" }] },
    ],
    steps: [
      { id: "gather", title: "Read the syllabus and past tests", estSeconds: 1 },
      { id: "draft", title: "Draft the questions", estSeconds: 1 },
      { id: "check", title: "Check every answer key", estSeconds: 1 },
      { id: "save", title: "Save the draft test", estSeconds: 1 },
    ],
  },
  {
    id: "fee_attendance_report",
    title: "Fee and attendance report",
    blurb: "Collections, pending dues and attendance for a period, as a short summary.",
    perm: "fees.view",
    effect: "read",
    fields: [period, { kind: "select", id: "scope", label: "Include", default: "both", options: [{ value: "both", label: "Fees and attendance" }, { value: "fees", label: "Fees only" }, { value: "attendance", label: "Attendance only" }] }],
    steps: [
      { id: "fees", title: "Add up fee collections and dues", estSeconds: 1, only: { field: "scope", in: ["both", "fees"] } },
      { id: "attend", title: "Count attendance", estSeconds: 1, only: { field: "scope", in: ["both", "attendance"] } },
      { id: "report", title: "Write the summary", estSeconds: 1 },
    ],
  },
  {
    id: "needs_attention",
    title: "Needs attention",
    blurb: "What the centre should look at today: pending admissions, overdue fees, unmarked attendance.",
    perm: "dashboard.view",
    effect: "read",
    fields: [],
    steps: [
      { id: "scan", title: "Scan today's queues", estSeconds: 1 },
      { id: "rank", title: "Rank what matters", estSeconds: 1 },
    ],
  },
];

export const skillById = (id: string): SkillDef | undefined => SKILLS.find((s) => s.id === id);
/** Skills this role may see and start. */
export const skillsFor = (role: Role | null | undefined): SkillDef[] => SKILLS.filter((s) => can(role, s.perm));

const fieldSchema = (f: FieldDef): z.ZodType<string | number> =>
  f.kind === "select" ? z.enum(f.options.map((o) => o.value) as [string, ...string[]]) : z.coerce.number().int().min(f.min).max(f.max);

/** Validates raw form values against the skill's own fields. Unknown keys are dropped; a bad value is a field error. */
export function parseValues(skill: SkillDef, raw: Record<string, unknown>): { ok: true; values: Record<string, string | number> } | { ok: false; fieldErrors: Record<string, string> } {
  const values: Record<string, string | number> = {};
  const fieldErrors: Record<string, string> = {};
  for (const f of skill.fields) {
    const r = fieldSchema(f).safeParse(raw[f.id] ?? f.default);
    if (r.success) values[f.id] = r.data;
    else fieldErrors[f.id] = f.kind === "number" ? `Enter a whole number from ${f.min} to ${f.max}.` : "Choose one of the options.";
  }
  return Object.keys(fieldErrors).length ? { ok: false, fieldErrors } : { ok: true, values };
}

/** Compiles validated values into the plan `startRun` takes. Step names are `demo.<skill>.<step>` until real executors exist. */
export function compileSkill(skill: SkillDef, values: Record<string, string | number>): { actor: { purpose: string; inputRefs: string[] }; mode: "chat"; plan: PlanStepInput[] } {
  return {
    actor: { purpose: `skill:${skill.id}`, inputRefs: [] },
    mode: "chat",
    plan: skill.steps.filter((s) => !s.only || s.only.in.includes(String(values[s.only.field]))).map((s) => ({ id: s.id, name: `demo.${skill.id}.${s.id}`, title: s.title, estSeconds: s.estSeconds, args: values })),
  };
}
