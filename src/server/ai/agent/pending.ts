import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { aiPendingActions } from "@/db/schema";
import { audit, runVia } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { isUuid } from "../../access";
import type { Scope } from "../../scope";
import "../testgen/tool";
import { assertAiAllowed } from "./call";
import { toolByName, type ExecResult, type PreviewLines, type ToolCtx } from "./tools";

/** A confirmation token lives this long. */
export const CONFIRM_TTL_MS = 10 * 60_000;

/** Stable JSON (sorted keys), so the same payload always hashes the same. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
export const payloadHash = (userId: string, tool: string, payload: unknown) => createHash("sha256").update(`${userId}\n${tool}\n${stable(payload)}`).digest("hex");

export type PendingCard = { type: "preview"; actionId: string; tool: string; preview: PreviewLines; expiresAt: string };

/** Stores a proposed write. Nothing is executed. */
export async function createPending(db: DB, scope: Scope, tool: string, payload: Record<string, unknown>, preview: PreviewLines, now = new Date()): Promise<PendingCard> {
  const expiresAt = new Date(now.getTime() + CONFIRM_TTL_MS);
  // A write that names a branch can only be prepared where the owner switched the assistant on for that branch.
  if (typeof payload.branchId === "string" && payload.branchId && !(await isAiEnabled(db, payload.branchId, "assistant"))) throw new UserError(AI_OFF_MESSAGE);
  const [row] = await db.insert(aiPendingActions).values({ userId: scope.userId, tool, payload, payloadHash: payloadHash(scope.userId, tool, payload), preview, expiresAt }).returning({ id: aiPendingActions.id });
  return { type: "preview", actionId: row.id, tool, preview, expiresAt: expiresAt.toISOString() };
}

export type ConfirmOutcome = { ok: true; result: ExecResult } | { ok: false; error: string };

/**
 * The single place an assistant write happens. Checks, in order: the token belongs to this user, it is still pending (a token is
 * single-use: it is claimed with one conditional UPDATE, so a double tap or a replay finds it already taken), it has not expired,
 * the stored payload still hashes to what was previewed, and the person still holds the permission. Then it runs the same
 * server function the normal screen uses, with the acting user's own scope, stamping the audit rows "via ai_assistant".
 */
export async function confirmPending(db: DB, scope: Scope, id: string, opts: { ip?: string; now?: Date; llm?: ToolCtx["llm"] } = {}): Promise<ConfirmOutcome> {
  const now = opts.now ?? new Date();
  if (!isUuid(id)) return { ok: false, error: "This confirmation is not valid." };
  const [row] = await db.select().from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId)));
  if (!row) return { ok: false, error: "This confirmation is not valid." };
  if (row.status !== "pending") return { ok: false, error: row.status === "confirmed" ? "This was already done. Nothing was repeated." : row.status === "cancelled" ? "This was cancelled." : "This could not be completed earlier. Ask the assistant again." };
  if (row.expiresAt.getTime() <= now.getTime()) {
    await db.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
    return { ok: false, error: "This confirmation expired (10 minutes). Ask the assistant again." };
  }
  if (row.payloadHash !== payloadHash(row.userId, row.tool, row.payload)) return { ok: false, error: "This confirmation does not match what was shown, so nothing was done." };
  const tool = toolByName(row.tool);
  if (!tool || tool.kind !== "write" || !tool.execute) return { ok: false, error: "This action is no longer available." };
  if (!can(scope.role, tool.perm)) return { ok: false, error: new AuthzError().message };
  // The kill switch and the branch switch stop a card that was prepared before they were thrown. The token stays pending.
  try {
    const payloadBranch = typeof (row.payload as Record<string, unknown>)?.branchId === "string" ? String((row.payload as Record<string, unknown>).branchId) : "";
    await assertAiAllowed(db, scope, "assistant", { branchId: payloadBranch || undefined, now });
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    throw e;
  }
  // Claim the token: only one caller can move it from pending to confirmed.
  const claimed = await db.update(aiPendingActions).set({ status: "confirmed" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending"))).returning({ id: aiPendingActions.id });
  if (!claimed.length) return { ok: false, error: "This was already done. Nothing was repeated." };
  const ctx: ToolCtx = { db, scope, ip: opts.ip ?? "", now, actionId: id, llm: opts.llm };
  try {
    const result = await runVia("ai_assistant", () => tool.execute!(ctx, row.payload as Record<string, unknown>));
    await db.update(aiPendingActions).set({ result }).where(eq(aiPendingActions.id, id));
    await audit(db, { userId: scope.userId, userName: scope.userName, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool: row.tool, via: "ai_assistant" }, ip: opts.ip });
    return { ok: true, result };
  } catch (e) {
    const message = e instanceof UserError || e instanceof AuthzError ? e.message : "Something went wrong, so nothing was saved. Please try again.";
    if (!(e instanceof UserError || e instanceof AuthzError)) console.error("assistant action failed:", (e as Error)?.name ?? "unknown");
    await db.update(aiPendingActions).set({ status: "failed", result: { error: message } }).where(eq(aiPendingActions.id, id));
    return { ok: false, error: message };
  }
}

export async function cancelPending(db: DB, scope: Scope, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const done = await db.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending"))).returning({ id: aiPendingActions.id });
  return done.length > 0;
}
