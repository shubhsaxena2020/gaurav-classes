import { z } from "zod";
import type { DB } from "@/db";
import { UserError, AuthzError } from "@/lib/errors";
import { can, type Permission, type Role } from "@/lib/permissions";
import { matchRank, resolveBatch, resolveBranch, resolveStudent } from "../resolve";
import { searchStaffStudents, staffStudent } from "../../../student-access";
import { isUuid } from "../../../access";
import type { ToolCtx } from "../tools";

export const text = z.string().trim().min(1).max(500);
export const day = z.iso.date().describe("YYYY-MM-DD in India");
export const money = z.number().nonnegative().multipleOf(0.01).describe("Indian rupees, up to two decimal places");
export class Ask extends UserError {
  constructor(
    message: string,
    public options: string[] = [],
  ) {
    super(message);
  }
}
export function need<T>(value: T | undefined | null, message: string): T {
  if (value == null) throw new Ask(message);
  return value;
}
function found<T>(r: { ok: true; value: T } | { ok: false; error: string } | { clarify: true; question: string; options: string[] }): T {
  if ("clarify" in r) throw new Ask(r.question, r.options);
  if (!r.ok) throw new Ask(r.error);
  return r.value;
}
export async function student(c: ToolCtx, name: string, batchId?: string, includeInactive = false) {
  if (c.scope.role === "teacher") {
    if (isUuid(name)) return need(await staffStudent(c.db, c.scope, name), "Which student from your batch?");
    return pick(await searchStaffStudents(c.db, c.scope, name, 100), name, (r) => r.name, "student from your batch");
  }
  return found(await resolveStudent(c.db, c.scope, name, { userText: c.userText, batchId, includeInactive }));
}
export const batch = async (c: ToolCtx, name: string) => found(await resolveBatch(c.db, c.scope, name, c.userText));
export const branch = async (c: ToolCtx, name?: string) => found(await resolveBranch(c.db, c.scope, name));
export function pick<T extends { id: string }>(rows: T[], key: string, label: (r: T) => string, kind: string) {
  const option = (r: T) => label(r) + " · " + r.id.slice(-6);
  const exact = rows.filter((r) => r.id === key || option(r) === key || label(r).toLowerCase() === key.toLowerCase());
  const matches = exact.length ? exact : rows.filter((r) => matchRank(key, label(r)));
  if (matches.length !== 1) throw new Ask("Which " + kind + " do you mean?", (matches.length ? matches : rows).slice(0, 6).map(option));
  return matches[0];
}
export type Values = Record<string, unknown>;
export type Undo = { action: string; values: Values };
export type Saved = { undo?: Undo; link?: { href: string; label: string } };
export function change(
  label: string,
  before: string,
  after: string,
  state: unknown,
  run: (db: DB) => Promise<unknown>,
  undo?: (result: unknown) => Saved,
) {
  return {
    line: { label, value: before + " → " + after },
    state,
    run: async (db: DB) => {
      const result = await run(db);
      return undo?.(result);
    },
  };
}
export type Plan = ReturnType<typeof change>;
export type Entry = {
  name: string;
  purpose: string;
  perm: Permission;
  schema: z.ZodType;
  intent: RegExp;
  allowed: (role: Role) => boolean;
  prepare: (ctx: ToolCtx, v: Values) => Promise<Plan | Plan[]>;
};
export function action<S extends z.ZodType>(
  name: string,
  purpose: string,
  perm: Permission,
  intent: RegExp,
  schema: S,
  prepare: (ctx: ToolCtx, values: z.infer<S>) => Promise<Plan | Plan[]>,
  roles?: Role[],
): Entry {
  const allowed = (role: Role) => can(role, perm) && (!roles || roles.includes(role));
  return {
    name,
    purpose,
    perm,
    schema,
    intent,
    allowed,
    async prepare(ctx, values) {
      if (!allowed(ctx.scope.role)) throw new AuthzError();
      const parsed = schema.safeParse(values);
      if (!parsed.success)
        throw new Ask(
          "Please check " + parsed.error.issues.map((i) => i.path.join(".") || "the fields").join(", ") + " for " + purpose.toLowerCase() + ".",
        );
      return prepare(ctx, parsed.data);
    },
  };
}
export const describe = (values: object) =>
  Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => k + " " + (v === null || v === "" ? "empty" : String(v)))
    .join(", ");
export const edit = /\b(edit|change|set|update|rename|correct|assign|replace)\b/i;
export const remove = /\b(delete|remove|drop|cancel)\b/i;
export const add = /\b(add|create|make|new|schedule|set up)\b/i;
