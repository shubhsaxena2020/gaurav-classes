import { ZodError } from "zod";
import { AuthzError, BillError, UserError } from "./errors";

export { AuthzError, UserError };

export type ActionState = { billId?: string; ok?: boolean; error?: string; fieldErrors?: Record<string, string>; message?: string; data?: unknown; /** Values to put back in a form after an error (never passwords). */ fields?: Record<string, string> };

/** Converts known errors into a form-friendly state, so no stack traces or personal data reach the client. */
export function toActionError(e: unknown): ActionState {
  if (e instanceof AuthzError) return { error: e.message };
  if (e instanceof ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of e.issues) {
      const k = issue.path.join(".") || "_";
      if (!fieldErrors[k]) fieldErrors[k] = issue.message;
    }
    return { error: "Please fix the highlighted fields.", fieldErrors };
  }
  if (e instanceof BillError) return { error: e.message, billId: e.billId };
  if (e instanceof UserError) return { error: e.message };
  // Re-throw Next.js redirect/notFound control-flow errors.
  if (e && typeof e === "object" && "digest" in e && typeof (e as { digest: unknown }).digest === "string" && (e as { digest: string }).digest.startsWith("NEXT_")) throw e;
  console.error("action failed:", (e as Error)?.name ?? "unknown");
  return { error: "Something went wrong. Please try again." };
}

export function formObject(fd: FormData): Record<string, string> {
  const o: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) o[k] = v;
  return o;
}
