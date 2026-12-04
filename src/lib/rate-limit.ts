import { UserError } from "./errors";

/**
 * Fixed-window in-memory rate limiter (per server instance). Good enough for a single-clinic
 * deployment; swap for a shared store (e.g. Redis/Upstash) when running many instances.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k);
  }
  const b = buckets.get(key);
  if (!b || b.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  b.count++;
  if (b.count > limit) return { ok: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
  return { ok: true, retryAfterSec: 0 };
}

export function resetRateLimit(key: string) {
  buckets.delete(key);
}

/** Read-only check: is `key` at/over `limit` in its current window? */
export function isLimited(key: string, limit: number): { limited: boolean; retryAfterSec: number } {
  const b = buckets.get(key);
  const now = Date.now();
  if (!b || b.resetAt < now) return { limited: false, retryAfterSec: 0 };
  return { limited: b.count >= limit, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
}

/** Record one event (e.g. a failed login) against `key`. */
export function hit(key: string, windowMs: number) {
  rateLimit(key, Number.MAX_SAFE_INTEGER, windowMs);
}

/** Thrown when a limit is hit. Its message is safe to show; `retryAfterSec` is for Retry-After headers. */
export class RateLimitError extends UserError {
  constructor(public retryAfterSec: number, what = "requests") {
    super(`Too many ${what}. Please wait ${retryAfterSec} second${retryAfterSec === 1 ? "" : "s"} and try again.`);
    this.name = "RateLimitError";
  }
}

/** Counts one event against `key` and throws RateLimitError once `limit` is exceeded in the window. */
export function enforceLimit(key: string, limit: number, windowMs: number, what?: string) {
  const r = rateLimit(key, limit, windowMs);
  if (!r.ok) throw new RateLimitError(r.retryAfterSec, what);
}

/** Per-user ceilings for mutating actions: a general one for every staff action and tighter ones for sensitive actions. */
export const USER_LIMITS = {
  /** Every staff action (create, edit, record). Far above real use, below scripted abuse. */
  actions: { limit: 240, windowMs: 60_000 },
  /** Anything that creates or resets a sign-in. */
  credentials: { limit: 30, windowMs: 60 * 60_000 },
  /** File uploads and CSV imports. */
  uploads: { limit: 20, windowMs: 10 * 60_000 },
  /** Student autosave and progress pings. */
  student: { limit: 600, windowMs: 60_000 },
  /** File-open routes. */
  files: { limit: 120, windowMs: 60_000 },
  /** R4b: messages to the AI assistant (each can be several model calls, which ai_calls also caps per hour). */
  assistant: { limit: 20, windowMs: 60_000 },
} as const;

export function limitUser(kind: keyof typeof USER_LIMITS, userId: string, what?: string) {
  const { limit, windowMs } = USER_LIMITS[kind];
  enforceLimit(`u:${kind}:${userId}`, limit, windowMs, what);
}
