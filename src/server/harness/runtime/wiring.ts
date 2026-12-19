/** Production wiring for the routes: the authority loader over the DB and the (swappable) step executor. Later packages register the real executor. */
import { getDb } from "@/db";
import { dbAuthorityLoader } from "./authority";
import type { Deps, StepExecutor } from "./engine";
import { demoExecutor, demoExecutorEnabled, demoFixtureVerified } from "../workspace/demo-executor";

const g = globalThis as unknown as { __gcHarnessExecutor?: StepExecutor };
const unwired: StepExecutor = async () => ({ status: "error", code: "tool_failed", message: "No step executor is registered yet.", retryable: false });

export const registerStepExecutor = (ex: StepExecutor) => {
  g.__gcHarnessExecutor = ex;
};
/** True when some executor can run steps here (a registered one, or the local-only demo). Launching is refused otherwise. */
export const executorAvailable = (): boolean => Boolean(g.__gcHarnessExecutor) || demoExecutorEnabled();
/** Like executorAvailable, but the demo also needs the designated fixture database (checked on the live connection). */
export async function executorReady(): Promise<boolean> {
  if (g.__gcHarnessExecutor) return true;
  return demoExecutorEnabled() && (await demoFixtureVerified(await getDb()));
}
export async function runtimeDeps(): Promise<{ db: Awaited<ReturnType<typeof getDb>>; deps: Deps }> {
  const db = await getDb();
  const demo = !g.__gcHarnessExecutor && demoExecutorEnabled() && (await demoFixtureVerified(db));
  return { db, deps: { loader: dbAuthorityLoader(db), txLoader: (tx) => dbAuthorityLoader(tx as unknown as typeof db), executor: g.__gcHarnessExecutor ?? (demo ? demoExecutor : unwired) } };
}
