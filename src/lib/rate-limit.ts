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
