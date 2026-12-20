/** Production wiring for the routes: the authority loader over the DB and the (swappable) step executor. Later packages register the real executor. */
import { getDb } from "@/db";
import { dbAuthorityLoader } from "./authority";
import type { Deps, StepExecutor } from "./engine";
import { harnessEnabled } from "../core/enabled";
import { demoExecutor, demoExecutorEnabled, demoFixtureVerified } from "../workspace/demo-executor";

const g = globalThis as unknown as { __gcHarnessExecutor?: StepExecutor };
const unwired: StepExecutor = async () => ({ status: "error", code: "tool_failed", message: "No step executor is registered yet.", retryable: false });

export const registerStepExecutor = (ex: StepExecutor) => {
  g.__gcHarnessExecutor = ex;
};
/** True only when the master switch is on AND some executor can run steps here (a registered one, or the local-only demo). Launching is refused otherwise. */
export const executorAvailable = (): boolean => harnessEnabled() && (Boolean(g.__gcHarnessExecutor) || demoExecutorEnabled());
/** `ready` is false when the only executor would be the demo and the connected database is not the marked fixture (checked now, on this connection). */
export async function runtimeDeps(): Promise<{ db: Awaited<ReturnType<typeof getDb>>; deps: Deps; ready: boolean }> {
  const db = await getDb();
  const demo = !g.__gcHarnessExecutor && demoExecutorEnabled();
  const ready = harnessEnabled() && (Boolean(g.__gcHarnessExecutor) || (demo && (await demoFixtureVerified(db))));
  return {
    db,
    ready,
    deps: {
      loader: dbAuthorityLoader(db),
      txLoader: (tx) => dbAuthorityLoader(tx as unknown as typeof db),
      // Admission re-verifies the fixture on the start transaction itself.
      admit: demo ? (tx) => demoFixtureVerified(tx) : undefined,
      executor: g.__gcHarnessExecutor ?? (ready ? demoExecutor : unwired),
    },
  };
}
