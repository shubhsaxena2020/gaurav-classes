import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiPendingActions, auditLog } from "@/db/schema";
import type { DB } from "@/db";
import { can, type Permission } from "@/lib/permissions";
import { listPayments } from "../../../fees";
import { AuthzError, UserError } from "@/lib/errors";
import { saveStudentEdits, studentsById } from "../../../students";
import { isUuid } from "../../../access";
import { aiScope } from "../call";
import { defineTool, registerTool, type Prepared, type ToolCtx } from "../tools";
import { Ask, type Plan, type Undo } from "./base";
import { students, restoreStudent } from "./students";
import { academic } from "./academic";
import { lateFee, undoLateFees } from "./late-fee";
import { schedule, restoreCancellation } from "./schedule";
import { teaching } from "./teaching";
import { registers } from "./registers";
import { importStudents, undoImport } from "./import-students";
import { office } from "./office";
import { family } from "./family";
import { live } from "./live";
import { pageFor } from "../operations";

export const actions = [...students, lateFee, ...academic, ...schedule, ...teaching, ...office, ...registers, ...family, ...live];
// Frequent operations fit in one call. Keep their field names visible even before action_help.
const commonFields: Record<string, string> = {
  late_fee: "amount (rupees including tax, once per overdue active account),batch? (omit for all overdue)",
  move_batch: "student (one name, list ref R1, list of names or IDs, or ALL),from,to",
  cancel_classes: "date,batch? (omit for all classes on that day),reason? (notifies each class)",
  add_student: "name,phone,batch?,branch?",
  edit_student: 'student,changes:{phone?,school?,guardianPhone?} e.g. {"student":"[STU_1]","changes":{"school":"New school"}}',
  cover_unit: "batch,unit (title only),subject?,covered (true or false)",
  ask_leave: "from,to (repeat the same YYYY-MM-DD for one day),kind (leave or medical),reason",
  change_class: "batch,date,start (original HH:MM),action (move/room/cancel),reason (other/exam/illness/weather/teacher_leave/room_unavailable/holiday),newStart?,newEnd?,newDate?,room?",
  decide_request: "request (student name plus leave, or request id),decision (approve/reject),reason?",
  enter_marks: "student,batch,test,score,maximum (13/20 means score 13 and maximum 20),date? (omit for today, same fields for corrections)",
  make_test: "batch,title,date,start,end (HH:MM),durationMin,count,chapter? (omit for any bank questions),publish (boolean)",
  add_expense: "purpose,amount (rupees),branch?,date?",
};
const entry = (ctx: ToolCtx, name: string) => {
  const e = name === importStudents.name ? importStudents : actions.find((a) => a.name === name);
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
const screens: Record<string, [Permission, string, string]> = {
  add_staff: ["staff.manage","staff/new","Create the login on the Staff page. Keep passwords out of chat."],
  change_password: ["account.manage","account","Change your password on the Account page. Keep passwords out of chat."],
  reset_password: ["staff.manage","staff","Select the staff member and reset their password privately."],
  student_login: ["students.manage","students","Select the student to issue a login or reset a password privately."],
  sign_in: ["account.manage","account","You are signed in. Check your account here. To switch accounts, sign out first."],
  connect_account: ["live.host","classes","Connect Google Meet or YouTube on the Classes page and approve access with Google."],
  delete_branch: ["branches.manage","centre","Branch deletion is unavailable. You can review centre details here."],
  refund: ["fees.refund","fees/payments","Find the receipt and open its ledger to review and issue the refund."],
};
async function onScreen(ctx: ToolCtx, action: string, receipt?: unknown) {
  const [perm,page,message] = screens[action];
  if (!can(ctx.scope.role,perm)) throw new AuthzError();
  const card = pageFor(ctx,page);
  let summary = message;
  if (action==="refund" && typeof receipt==="string" && receipt.trim()) {
    const payments = await listPayments(ctx.db,await aiScope(ctx.db,ctx.scope,"assistant"),{receipt:receipt.trim()});
    if (payments.length===1) {
      card.href = "/fees/ledger/"+payments[0].enrolmentId;
      card.title = "Fee ledger";
      card.label = "Review refund";
      summary = "Check the receipt and issue the refund on the fee ledger.";
    }
  }
  return {kind:"answer" as const,model:{page:card.href.slice(1),message:summary},card,summary};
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
      if (action === importStudents.name) return {kind:"error",message:"Use read_attachment with purpose preview_students."};
      if (action && Object.hasOwn(screens,action)) return onScreen(ctx,action);
      if (action && action !== "undo") {
        const e = entry(ctx, action);
        return { kind: "answer", model: { action, purpose: e.purpose, fields: z.toJSONSchema(e.schema) } };
      }
      for (const [name,[perm,,message]] of Object.entries(screens)) if (can(ctx.scope.role,perm)) list.push([name,message]);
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
  const atomic = ["late_fee","cancel_classes","move_batch"].includes(e.name);
  if (!prior && rows.length>1 && (e===lateFee || e.name==="cancel_classes"))
    throw new Ask("Choose one batch or the whole centre for this change.");
  if (req.action === "edit_student" || req.action === "student_active") {
    const ids = rows.map(r=>r.student).filter((id): id is string => typeof id === "string" && isUuid(id));
    if (new Set(ids).size !== ids.length) throw new Ask("Combine changes for the same student on one line.");
    if (ids.length) ctx.editRows = new Map((await studentsById(ctx.db,ctx.scope,ids)).map(s=>[s.id,s]));
  }
  if (prior && e===lateFee) plans.push(...await undoLateFees(ctx,items));
  else for (const item of items) {
    const index = plans.length;
    const action = entry(ctx, item.action);
    const result = prior && action.name==="cancel_classes" ? await restoreCancellation(ctx,String(item.values.id),String(item.values.label))
      : prior && action === importStudents ? await undoImport(ctx,item.values)
      : prior && item.values.version ? await restoreStudent(ctx,item) : await action.prepare({ ...ctx, actionId: ctx.actionId && ctx.actionId + "-" + index }, item.values);
    plans.push(...(Array.isArray(result) ? result : [result]));
    if (!atomic && plans.length > 50) throw new Ask("Choose up to 50 changes at a time.");
  }
  if (!plans.length) throw new Ask("No matching records. Which records should change?");
  const lines = plans.map((p) => p.line);
  const decisions = new Set(rows.map(row => row.decision));
  if (decisions.size > 1) throw new Ask("Prepare approvals and rejections separately.");
  const decision = rows[0].decision;
  const title = e.name==="move_batch" ? "Move "+lines.length+(lines.length===1 ? " student" : " students") : decision === "approve" || decision === "reject"
    ? (decision === "approve" ? "Approve " : "Reject ") + (req.action === "moderate_note" ? "note" : "request")
    : e.purpose;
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
    payload: { ...req, child: c.child, digest, undoOf: prior?.source },
    preview: { historyDetails: !["import_students", "add_student", "enter_marks"].includes(e.name), title: (prior ? "Undo · " : "") + title + (lines.length > 1 && e.name!=="move_batch" ? " (" + lines.length + ")" : ""), lines },
  };
  if (atomic && lines.length>1) preview.preview.warnings = ["All listed changes must be confirmed together. For a different selection, request a new preview."];
  return { preview, plans, atomic, scope:ctx.scope };
}
// A single uploaded list is reconstructed from the stored table, never from model-supplied rows.
export async function previewStudentImport(ctx: ToolCtx, file: string, part: number, branch?: string) {
  try {
    return (await build(ctx, { action: importStudents.name, values: { file, part, branch } })).preview;
  } catch (e) {
    if (e instanceof Ask) return { kind: "clarify" as const, question: e.message, options: e.options };
    throw e;
  }
}

registerTool(
  defineTool({
    name: "do_action",
    perm: "assistant.use",
    kind: "write",
    schema,
    description:
      "Preview one dashboard action, or up to 50 of the same action as a values array. Check action_help first. Only for an explicit request in the user's own message. Use undo for Undo that.",
    forRole: role => [
      "Preview only explicit user changes. Pass action and a values object with these exact keys. Use action_help for other actions or details. Copy masked references including PHONE verbatim into fields, the server resolves them. Never request unmasking. Use action undo with empty values.",
      ...actions.filter(a => a.allowed(role) && commonFields[a.name]).map(a => a.name + "(" + commonFields[a.name] + ")"),
    ].join("\n"),
    async prepare(ctx, req) {
      try {
        const screen = Object.hasOwn(screens,req.action);
        if (!screen && req.action !== "undo") entry(ctx, req.action);
        if (req.action === importStudents.name) return {kind:"error",message:"Use read_attachment with purpose preview_students."};
        if (screen && req.action!=="refund") return onScreen(ctx,req.action);
        if(!Array.isArray(req.values) && typeof req.values.student==="string" && /^R\d+$/i.test(req.values.student)){
          const ids=ctx.results?.get(req.values.student)?.studentIds;
          if(!ids?.length) throw new Ask("Choose an ungrouped list of students before making this change.");
          const row=req.values;
          if(req.action==="move_batch") req={...req,values:{...row,student:ids}};
          else if(ids.length===1) req={...req,values:{...row,student:ids[0]}};
          else throw new Ask("Select one student for this change, or use a batch move for the whole list.");
        }
        const values = Array.isArray(req.values) ? req.values : [req.values];
        if ((ctx.tainted || ctx.attachments?.length) && values.length > 1)
          return { kind: "error", message: "Prepare one change per call so each can be checked and confirmed separately." };
        if (screen) return onScreen(ctx,req.action,values[0]?.receipt);
        return (await build(ctx, req)).preview;
      } catch (e) {
        if (e instanceof Ask) return { kind: "clarify", question: e.message, options: e.options };
        throw e;
      }
    },
    async execute(ctx, p) {
      if (!ctx.actionId) throw new AuthzError();
      const { plans, preview, atomic, scope } = await build(
        { ...ctx, child: typeof p.child === "string" ? p.child : undefined },
        schema.parse({ action: p.action, values: p.values }),
      );
      if (preview.payload.digest !== p.digest) throw new Changed(preview);
      const omit = z
        .array(z.number().int().nonnegative().lt(plans.length))
        .max(50)
        .parse(ctx.omit ?? []);
      if (atomic && omit.length) throw new UserError("This change must be saved together. Request a new preview for a different selection.");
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
          if (atomic || !(e instanceof UserError || e instanceof AuthzError) || plans.length === 1) throw e;
          messages.push(label + " failed. " + e.message);
        }
      }
      if (!successes) throw new UserError(messages.join(" "));
      if (successes === plans.length && typeof preview.payload.undoOf === "string") {
        await ctx.db.update(aiPendingActions).set({ result: sql`${aiPendingActions.result} || '{"undone":true}'::jsonb` })
          .where(and(eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.id, preview.payload.undoOf)));
      }
      return {
        message: atomic || plans.length === 1 ? preview.preview.title + " — saved." : messages.join(" "),
        link,
        kick: true,
        undo: p.action !== "undo" && successes === undo.length ? undo : undefined,
      };
    },
  }),
);
