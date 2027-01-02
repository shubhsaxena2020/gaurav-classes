import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { DEMO_PASSWORD, hasPilotAccess } from "./demo-access";
import type { DB } from "@/db";
import { authThrottle, userBranches, userSessions, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { normalizePhone } from "@/lib/phone";
import { LOCKOUT_MINUTES, LOCKOUT_THRESHOLD } from "@/lib/security";
import type { Role } from "@/lib/permissions";

export type AuthedUser = {
  id: string;
  name: string;
  role: Role;
  phone: string;
  email: string | null;
  sessionVersion: number;
  branchIds: string[];
};

export type LoginResult = { ok: true; user: AuthedUser } | { ok: false; error: string; locked?: boolean; busy?: boolean };

// Unknown identifiers take as long as wrong passwords (no user-enumeration timing signal).
let dummyHash: string | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hashSync("not-a-real-password", 10));

export async function loadAuthedUser(db: DB, userId: string, sessionId?: string): Promise<AuthedUser | null> {
  // Validate the session and read current permissions in one snapshot. Never load the password hash.
  const [user] = await db.select({
    id: users.id, name: users.name, role: users.role, phone: users.phone, email: users.email,
    sessionVersion: users.sessionVersion,
    branchIds: sql<string[]>`array(select ub.branch_id from ${userBranches} ub where ub.user_id = ${users.id})`,
  }).from(users).where(and(
    eq(users.id, userId), eq(users.active, true), isNull(users.deletedAt),
    sessionId === undefined ? undefined : sql`exists (select from ${userSessions} s where s.id = ${sessionId}::uuid
      and s.user_id = ${users.id} and s.revoked_at is null)`,
  ));
  return user ?? null;
}

/** One answer for a wrong password, an unknown account, an inactive account and a locked or throttled one, so the response says nothing about which accounts exist. */
export const LOGIN_FAILED = "Incorrect phone/email or password. If this keeps happening your account may be temporarily locked: wait about 15 minutes or ask an admin.";
const THROTTLE_WINDOW_MIN = 15;
const THROTTLE_ACCOUNT = 20;
const THROTTLE_IP = 60;

/**
 * Pacing for a saturated source IP (password-spray brake). The IP is never a gate (a coaching centre shares one address), but once the IP is saturated
 * every sign-in from it waits for its turn before any password is checked: one slot per paceMs, per instance.
 * - Saturated means durable failures PLUS attempts currently in flight from that IP, so a burst arriving just below the threshold is already paced.
 * - Admission is bounded: a slot is handed out only when its wait fits maxWaitMs. A request that does not fit is NOT checked and NOT counted; it gets
 *   BUSY_LOGIN ("try again in a few seconds", busy: true) so a burst can never pile onto the password check together. The stored backlog therefore never
 *   exceeds what was admitted (at most maxWaitMs + paceMs ahead), and a valid sign-in a moment after the burst is not delayed by phantom reservations.
 * A correct password still gets through: immediately once the queue has drained, or after its slot.
 */
export const loginPacing = { paceMs: 750, maxWaitMs: 4000 };
export const BUSY_LOGIN = "Many people are signing in from your network right now. Please try again in a few seconds.";
const ipState = new Map<string, { next: number; inflight: number }>();
const stateOf = (ip: string) => {
  let st = ipState.get(ip);
  if (!st) ipState.set(ip, (st = { next: 0, inflight: 0 }));
  return st;
};
/** Returns false when the request cannot be scheduled within the wait budget (overload). */
async function paceSaturatedIp(ip: string): Promise<boolean> {
  const st = stateOf(ip);
  const now = Date.now();
  const turn = Math.max(now, st.next);
  if (turn - now > loginPacing.maxWaitMs) return false;
  st.next = turn + loginPacing.paceMs;
  if (turn > now) await new Promise((r) => setTimeout(r, turn - now));
  return true;
}
function releaseIp(ip: string) {
  const st = ipState.get(ip);
  if (!st) return;
  st.inflight--;
  if (st.inflight <= 0 && st.next <= Date.now()) ipState.delete(ip);
}

/** Failed attempts per normalised account and per IP, counted in the database so they hold across serverless instances. */
async function throttled(db: DB, keys: string[]): Promise<boolean> {
  const rows = await db.select({ key: authThrottle.key, n: authThrottle.failures }).from(authThrottle).where(and(inArray(authThrottle.key, keys), sql`${authThrottle.windowStart} > now() - make_interval(mins => ${THROTTLE_WINDOW_MIN})`));
  return rows.some((r) => r.n >= (r.key.startsWith("ip:") ? THROTTLE_IP : THROTTLE_ACCOUNT));
}
async function ipFailures(db: DB, ip: string): Promise<number> {
  const rows = await db.select({ n: authThrottle.failures }).from(authThrottle).where(and(eq(authThrottle.key, `ip:${ip}`), sql`${authThrottle.windowStart} > now() - make_interval(mins => ${THROTTLE_WINDOW_MIN})`));
  return rows[0]?.n ?? 0;
}
async function countFailure(db: DB, keys: string[]) {
  for (const key of keys) {
    await db.execute(sql`insert into auth_throttle (key, failures, window_start) values (${key}, 1, now())
      on conflict (key) do update set
        failures = case when auth_throttle.window_start <= now() - make_interval(mins => ${THROTTLE_WINDOW_MIN}) then 1 else auth_throttle.failures + 1 end,
        window_start = case when auth_throttle.window_start <= now() - make_interval(mins => ${THROTTLE_WINDOW_MIN}) then now() else auth_throttle.window_start end`);
  }
}

/**
 * An explicit admin reset or unlock also clears the account's sign-in throttle (its normalised phone and email keys), so the person can sign in
 * with the new password at once. The independent per-IP policy is left alone.
 */
export async function clearAccountThrottle(db: DB, userId: string) {
  const [u] = await db.select({ phone: users.phone, email: users.email }).from(users).where(eq(users.id, userId));
  const keys = [u?.phone ? `acct:${u.phone}` : "", u?.email ? `acct:${u.email.toLowerCase()}` : ""].filter(Boolean);
  if (keys.length) await db.delete(authThrottle).where(inArray(authThrottle.key, keys));
}

/**
 * Password check + DB-backed lockout. Rate limiting by IP also lives in the action layer.
 * The session that follows is only ever issued for the credential that was actually checked: after the password verifies, the user row is locked and
 * must still hold the same password hash and credential version (a reset that lands in between makes this sign-in fail), and the user returned to the
 * caller is read in that same locked transaction. Failures are counted with one atomic UPDATE, so parallel wrong attempts cannot undercount.
 */
export async function attemptLogin(db: DB, input: { identifier: string; password: string; ip?: string }, pilotToken?: string): Promise<LoginResult> {
  if (process.env.DEMO_PILOT === "1" && input.password === DEMO_PASSWORD && !await hasPilotAccess(pilotToken)) {
    return { ok: false, error: LOGIN_FAILED };
  }
  const ip = input.ip ?? "";
  if (!ip || ip === "unknown") return attemptLoginChecked(db, input);
  // Counted in flight from the very start, synchronously, so concurrent attempts see each other before any of them has recorded a failure.
  stateOf(ip).inflight++;
  try {
    return await attemptLoginChecked(db, input);
  } finally {
    releaseIp(ip);
  }
}

async function attemptLoginChecked(db: DB, input: { identifier: string; password: string; ip?: string }): Promise<LoginResult> {
  const id = input.identifier.trim();
  const phone = normalizePhone(id);
  const email = id.includes("@") ? id.toLowerCase() : null;
  if (!phone && !email) return { ok: false, error: "Enter your 10-digit mobile number or email." };
  const ip = input.ip ?? "";
  const keys = [`acct:${phone ?? email}`, ...(ip && ip !== "unknown" ? [`ip:${ip}`] : [])];
  const where = phone && email ? or(eq(users.phone, phone), eq(users.email, email)) : phone ? eq(users.phone, phone) : eq(users.email, email!);
  if (ip && ip !== "unknown" && (await ipFailures(db, ip)) + (ipState.get(ip)?.inflight ?? 1) - 1 >= THROTTLE_IP && !(await paceSaturatedIp(ip))) return { ok: false, busy: true, error: BUSY_LOGIN };
  const u = await db.query.users.findFirst({ where: and(where, isNull(users.deletedAt)) });
  const ok = await bcrypt.compare(input.password, u?.passwordHash ?? getDummyHash());
  // Durable admission gate on the ACCOUNT only: a saturated account bucket blocks before any password result is used, so every password check that goes ahead
  // (right or wrong) is counted by the durable account counter and the user-row lockout below. The IP bucket is deliberately NOT a gate: students share one
  // institute address, so a saturated IP must not stop an unrelated, unlocked account with the right password. Wrong or unknown-account attempts from a
  // saturated IP are still refused and still counted against the account counter, the IP counter and the row lockout.
  if (await throttled(db, keys.filter((k) => k.startsWith("acct:")))) return { ok: false, locked: true, error: LOGIN_FAILED };
  const fail = async (locked = false): Promise<LoginResult> => {
    await countFailure(db, keys);
    await audit(db, { action: "auth.login_failed", entity: "user", entityId: u?.id ?? "", ip });
    return { ok: false, error: LOGIN_FAILED, ...(locked ? { locked: true } : {}) };
  };
  if (!u || !ok || !u.active) {
    if (u) {
      // One statement: increment, and lock when the count reaches the threshold. A locked account is left as it is (its lock is not extended).
      const reached = sql`${users.failedLogins} + 1 >= ${LOCKOUT_THRESHOLD}`;
      const [after] = await db
        .update(users)
        .set({ failedLogins: sql`case when ${reached} then 0 else ${users.failedLogins} + 1 end`, lockedUntil: sql`case when ${reached} then now() + make_interval(mins => ${LOCKOUT_MINUTES}) else ${users.lockedUntil} end` })
        .where(and(eq(users.id, u.id), or(isNull(users.lockedUntil), sql`${users.lockedUntil} <= now()`)))
        .returning({ failed: users.failedLogins, lockedUntil: users.lockedUntil });
      if (after && after.failed === 0 && after.lockedUntil && after.lockedUntil.getTime() > Date.now()) await audit(db, { action: "auth.account_locked", entity: "user", entityId: u.id, ip, details: { minutes: LOCKOUT_MINUTES } });
    }
    return fail();
  }
  const outcome = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [cur] = await tx.select().from(users).where(and(eq(users.id, u.id), isNull(users.deletedAt))).for("update");
    if (!cur || !cur.active || cur.passwordHash !== u.passwordHash || cur.sessionVersion !== u.sessionVersion) return { kind: "changed" as const };
    if (cur.lockedUntil && cur.lockedUntil.getTime() > Date.now()) return { kind: "locked" as const, id: cur.id };
    if (cur.failedLogins || cur.lockedUntil) await tx.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, cur.id));
    const authed = await loadAuthedUser(tx, cur.id);
    return authed ? { kind: "ok" as const, user: authed } : { kind: "changed" as const };
  });
  if (outcome.kind === "locked") {
    await audit(db, { action: "auth.login_locked", entity: "user", entityId: outcome.id, ip });
    return { ok: false, locked: true, error: LOGIN_FAILED };
  }
  if (outcome.kind === "changed") return fail();
  await clearAccountThrottle(db, outcome.user.id);
  return { ok: true, user: outcome.user };
}
