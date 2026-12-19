/** Stop signals thrown INSIDE a unit (by ctx.checkpoint, ctx.paid, ctx.effect) and turned into run outcomes by the engine. Executors must not swallow them. */
export class StopSignal extends Error {
  constructor(readonly code: "fenced" | "authority" | "killed" | "budget" | "deadline" | "effect_unknown" | "cancelled", message: string, readonly detail?: unknown) {
    super(message);
    this.name = "StopSignal";
  }
}
/** Another worker owns the run now (generation moved) or the run is no longer `running`. Everything this worker holds is void. */
export class FencedError extends StopSignal {
  constructor(readonly runStatus: string) {
    super("fenced", `run is ${runStatus}; this worker no longer owns it`);
  }
}
export class AuthorityError extends StopSignal {
  constructor() {
    super("authority", "the actor no longer holds the right to run this");
  }
}
export class BudgetExceededError extends StopSignal {
  constructor(readonly exceeded: string[]) {
    super("budget", `budget exceeded: ${exceeded.join(", ")}`, exceeded);
  }
}
/** The outcome of an external effect is unknown and cannot be reconciled: never re-run blindly, a human decides. */
export class EffectUnknownError extends StopSignal {
  constructor(readonly effectKey: string) {
    super("effect_unknown", `effect ${effectKey} has an unknown outcome`);
  }
}
/** Throw from a paid call's function when the request provably never left (refunds the reservation). Anything else counts as billed. */
export class NotSentError extends Error {
  constructor(message = "request was not sent") {
    super(message);
    this.name = "NotSentError";
  }
}
