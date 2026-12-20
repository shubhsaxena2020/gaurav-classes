import { after } from "next/server";
import { getDb } from "@/db";
import { harnessEnabled } from "../core/enabled";
import { dbAuthorityLoader } from "../runtime/authority";
import { catchUpOnLogin, scheduleDeps } from "./service";

/**
 * Run-on-next-login fallback: after the response has gone out, make up any of THIS person's due scheduled tasks (and finish the ones in flight).
 * Throttled inside `catchUpOnLogin`, never throws, never delays the page, and does nothing unless HARNESS_ENABLED=1.
 */
export function kickSchedules(ownerId: string): void {
  if (!harnessEnabled()) return;
  try {
    after(async () => {
      try {
        const db = await getDb();
        await catchUpOnLogin(db, scheduleDeps(dbAuthorityLoader(db)), ownerId);
      } catch {
        /* the daily tick is the safety net */
      }
    });
  } catch {
    /* outside a request: nothing to do */
  }
}
