import { after } from "next/server";
import { getDb } from "@/db";
import { sql } from "drizzle-orm";
import { drainAll } from "./drain";
import { pushEnabled } from "./push";
import { whatsappEnabled } from "./live-whatsapp";
import { rowsOf } from "./rows";
import type { Scope } from "./scope";
import { checkBranchBroadcasts } from "./live-room";

export function kickLiveChecks(scope: Scope) {
  after(async () => {
    try {
      const db = await getDb();
      if (await checkBranchBroadcasts(db, scope) && (pushEnabled() || whatsappEnabled())) {
        await drainAll(db, { budgetMs: 25_000 });
      }
    } catch {
      // The next page, bell refresh or scheduled job can retry.
    }
  });
}

/**
 * Hobby crons run once a day, which is far too late for "today's class is cancelled". So code that has just enqueued urgent work calls this:
 * after the response has gone out, the same function instance drains the queue. If a job asked to come back within a few seconds (a push that
 * failed once), it waits for that and tries again, at most twice. Everything it leaves behind is picked up by the next kick, the daily cron or
 * "Run jobs now" on the System page. It never throws and never delays the response.
 */
export function kickDrain(opts: { always?: boolean } = {}) {
  if (!opts.always && !pushEnabled() && !whatsappEnabled()) return;
  try {
    after(async () => {
      try {
        const db = await getDb();
        for (let round = 0; round < 3; round++) {
          await drainAll(db, { budgetMs: 25_000 });
          const res = await db.execute(sql`select (extract(epoch from (min(run_after) - now())) * 1000)::int as ms from jobs where status = 'queued' and run_after > now() and run_after < now() + interval '20 seconds'`);
          const ms = rowsOf<{ ms: number | null }>(res)[0]?.ms;
          if (!ms) break;
          await new Promise((r) => setTimeout(r, Math.min(ms + 200, 20_000)));
        }
      } catch {
        /* the daily cron is the safety net */
      }
    });
  } catch {
    /* called outside a request (scripts, tests): nothing to do */
  }
}
