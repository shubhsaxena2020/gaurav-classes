/**
 * The ONE master switch for every harness entry point (run routes, artifact download route, workspace page, server actions, nav and
 * home-strip links). The harness is DORMANT in production: it is on only when HARNESS_ENABLED is exactly "1". Unset, "0", "true" and
 * anything else mean off. Fail closed: a missing or mistyped variable never turns it on.
 *
 * On top of this, a run needs a registered step executor (none is registered in Release 1) or the demo executor, which needs two more
 * explicit flags, a loopback gc_demo* database AND the `gc-harness-demo-fixture` database marker (see workspace/demo-executor.ts).
 */
export const harnessEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.HARNESS_ENABLED === "1";
