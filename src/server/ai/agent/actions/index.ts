import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiPendingActions, auditLog } from "@/db/schema";
import type { DB } from "@/db";
import { AuthzError, UserError } from "@/lib/errors";
import { saveStudentEdits, studentsById } from "../../../students";
import { isUuid } from "../../../access";
import { readOnlyRequest } from "../change-request";
import { aiScope } from "../call";
import { defineTool, registerTool, type Prepared, type ToolCtx } from "../tools";
import { Ask, type Plan, type Undo } from "./base";
import { students, restoreStudent } from "./students";
import { academic } from "./academic";
import { schedule } from "./schedule";
import { teaching } from "./teaching";
import { office } from "./office";
import { family } from "./family";
import { live } from "./live";
import { pageFor } from "../operations";

export const actions = [...students, ...academic, ...schedule, ...teaching, ...office, ...family, ...live];
const entry = (ctx: ToolCtx, name: string) => {
  const e = actions.find((a) => a.name === name);
  if (!e?.allowed(ctx.scope.role)) throw new AuthzError();
  return e;
};
const values = z.record(z.string(), z.unknown());
const schema = z.strictObject({ action: z.string(), values: z.union([values, z.array(values).min(1).max(50)]) });
type Request = z.infer<typeof schema>;
type Preview = Extract<Prepared, { kind: "preview" }>;
export class Changed extends Error {
  constructor(public fresh: Preview) {
    super("These records changed. Check the new preview before confirming.");
  }
}
registerTool(
  defineTool({
    name: "action_help",
    kind: "read",
    perm: "assistant.use",
    description: "List permitted dashboard actions, or give the fields and units of one action.",
    schema: z.strictObject({ action: z.string().optional() }),
    async prepare(ctx, { action }) {
      const list = actions.filter((a) => a.allowed(ctx.scope.role)).map((a) => [a.name, a.purpose]);
      if (action === "add_staff" && ["super_admin", "branch_admin"].includes(ctx.scope.role)) {
        return {
          kind: "answer",
          model: { page: "staff/new" },
          card: pageFor(ctx, "staff/new"),
          summary: "Create the login on the Staff page. Keep passwords out of chat.",
        };
      }
      if (action && action !== "undo") {
        const e = entry(ctx, action);
        return { kind: "answer", model: { action, purpose: e.purpose, fields: z.toJSONSchema(e.schema) } };
      }
      if (["super_admin", "branch_admin"].includes(ctx.scope.role)) list.push(["add_staff", "Open staff/new to set the initial password privately."]);
      return { kind: "answer", model: Object.fromEntries([...list, ["undo", "Undo the last supported change. Pass empty values."]]) };
    },
  }),
);

async function last(ctx: ToolCtx) {
  const [r] = await ctx.db
    .select({ id: aiPendingActions.id, result: aiPendingActions.result })
    .from(auditLog)
    .innerJoin(aiPendingActions, sql`${aiPendingActions.id}::text=${auditLog.entityId}`)
    .where(and(eq(auditLog.action, "ai.confirm"), eq(auditLog.userId, ctx.scope.userId), eq(aiPendingActions.userId, ctx.scope.userId)))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return { source: r?.id, items: (r?.result as { undo?: Undo[] } | undefined)?.undo };
}
async function build(c: ToolCtx, req: Request) {
  const ctx = { ...c, scope: await aiScope(c.db, c.scope, "assistant") };
  if (!ctx.scope.branchIds.length) throw new AuthzError();
  const rows = Array.isArray(req.values) ? req.values : [req.values];
  const prior = req.action === "undo" ? await last(ctx) : null;
  const items = prior ? prior.items : rows.map((values) => ({ action: req.action, values }));
  if (!items?.length)
    throw new Ask(
      "This change has no automatic undo. Open the affected record and edit it there. For a payment, use its receipt to request a refund.",
    );
  const plans: Plan[] = [];
  const e = entry(ctx, items[0].action);
  if (req.action === "edit_student" || req.action === "student_active") {
    const ids = rows.map(r=>r.student).filter((id): id is string => typeof id === "string" && isUuid(id));
    if (new Set(ids).size !== ids.length) throw new Ask("Combine changes for the same student on one line.");
    if (ids.length) ctx.editRows = new Map((await studentsById(ctx.db,ctx.scope,ids)).map(s=>[s.id,s]));
  }
  for (const item of items) {
    const index = plans.length;
    const action = entry(ctx, item.action);
    const result = prior && item.values.version ? await restoreStudent(ctx,item) : await action.prepare({ ...ctx, actionId: ctx.actionId && ctx.actionId + "-" + index }, item.values);
    plans.push(...(Array.isArray(result) ? result : [result]));
    if (plans.length > 50) throw new Ask("Choose up to 50 changes at a time.");
  }
  if (!plans.length) throw new Ask("No matching records. Which records should change?");
  const lines = plans.map((p) => p.line);
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        [prior?.source, plans.map((p) => [p.state, p.line])],
        (_, v) =>
          v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
      ),
    )
    .digest("hex");
  const preview: Preview = {
    kind: "preview",
    payload: { ...req, child: c.child, digest },
    preview: { title: (prior ? "Undo · " : "") + e.purpose + (lines.length > 1 ? " (" + lines.length + ")" : ""), lines },
  };
  return { preview, plans, scope:ctx.scope };
}
registerTool(
  defineTool({
    name: "do_action",
    perm: "assistant.use",
    kind: "write",
    schema,
    description:
      "Preview one dashboard action, or up to 50 of the same action as a values array. Check action_help first. Only for an explicit request in the user's own message. Use undo for Undo that.",
    async prepare(ctx, req) {
      try {
        if (req.action === "add_staff")
          return {
            kind: "answer",
            model: { page: "staff/new" },
            card: pageFor(ctx, "staff/new"),
            summary: "Add this account on the Staff page. Keep passwords out of chat.",
          };
        if (req.action !== "undo") entry(ctx, req.action);
        const values = Array.isArray(req.values) ? req.values : [req.values];
        if (readOnlyRequest(ctx.userText ?? "", ctx.recentUserText, !!ctx.tainted || !!ctx.attachments?.length, req.action, values))
          return { kind: "error", message: "Please ask for this change in your own message." };
        return (await build(ctx, req)).preview;
      } catch (e) {
        if (e instanceof Ask) return { kind: "clarify", question: e.message, options: e.options };
        throw e;
      }
    },
    async execute(ctx, p) {
      if (!ctx.actionId) throw new AuthzError();
      const { plans, preview, scope } = await build(
        { ...ctx, child: typeof p.child === "string" ? p.child : undefined },
        schema.parse({ action: p.action, values: p.values }),
      );
      if (preview.payload.digest !== p.digest) throw new Changed(preview);
      const omit = z
        .array(z.number().int().nonnegative().lt(plans.length))
        .max(50)
        .parse(ctx.omit ?? []);
      if (new Set(omit).size === plans.length) throw new UserError("Select at least one change.");
      const messages: string[] = [],
        undo: Undo[] = [];
      let link,
        successes = 0;
      const edits = plans.flatMap((plan,i)=>plan.edit && !omit.includes(i) ? [plan.edit] : []);
      if(new Set(edits.map(e=>e.student.id)).size !== edits.length) throw new UserError("Combine changes for the same student on one line.");
      const saved = edits.length > 1 ? await saveStudentEdits(ctx.db,scope,edits,ctx.ip) : undefined;
      for (const [i, plan] of plans.entries()) {
        if (omit.includes(i)) continue;
        const label = "Line " + (i + 1);
        try {
          const result = saved && plan.edit ? plan.reverse!(saved.get(plan.edit.student.id))
            : await ctx.db.transaction((tx) => plan.run(tx as unknown as DB));
          if (result?.undo) undo.push(result.undo);
          if (result?.link) link = result.link;
          successes++;
          messages.push(label + " saved.");
        } catch (e) {
          if (!(e instanceof UserError || e instanceof AuthzError) || plans.length === 1) throw e;
          messages.push(label + " failed. " + e.message);
        }
      }
      if (!successes) throw new UserError(messages.join(" "));
      return {
        message: plans.length === 1 ? preview.preview.title + " — saved." : messages.join(" "),
        link,
        kick: true,
        undo: p.action !== "undo" && successes === undo.length ? undo : undefined,
      };
    },
  }),
);
