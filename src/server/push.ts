import { and, eq, sql } from "drizzle-orm";
import { isDemoMode, type DB } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { enqueue, registerJob } from "./jobs";
import { rowsOf } from "./rows";
import { members } from "./live-members";
import { todayIST } from "@/lib/money";

/**
 * Web push (ERP-STUDY 4.5, phase F). The notification centre (phase E) stays the source of truth: publishing a change writes the event and its
 * recipient rows, and in the same transaction enqueues ONE push job for that publication (a bulk change that wrote 20 events is still one job).
 * The job turns it into at most one push per DEVICE: a person with several recipient rows (two children, several events) gets one message, and a
 * (group, device) pair has a unique delivery row, so a retry or a second run never sends twice.
 *
 * Push is optional. Without VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT it is off: nothing is enqueued, the opt-in page 404s and the inbox
 * shows no button. Everything still works through the inbox and WhatsApp.
 */
export const PUSH_MAX_ATTEMPTS = 3;
/** Wait before retrying deliveries that failed for a reason other than "subscription gone", by attempts made so far (seconds). */
const PUSH_RETRY_S = [15, 90];
export const MAX_DEVICES_PER_USER = 10;
const BATCH = 200;
const CONCURRENCY = 10;

export const pushEnabled = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
export const vapidPublicKey = () => (pushEnabled() ? process.env.VAPID_PUBLIC_KEY! : null);

// ---- transport (replaced in tests) ----------------------------------------------------------------

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushOutcome = { ok: true } | { ok: false; status: number; message: string };
export type PushTransport = (target: PushTarget, payload: string) => Promise<PushOutcome>;

const webPushTransport: PushTransport = async (t, payload) => {
  if (isDemoMode()) return { ok: false, status: 403, message: "Push delivery is disabled in demo mode." };
  // Checked again at send time (a stored row is not trusted): only the exact push services are ever contacted.
  if (!validEndpoint(t.endpoint)) return { ok: false, status: 0, message: "endpoint not allowed" };
  const mod = await import("web-push");
  const wp = (mod as unknown as { default?: typeof mod.default }).default ?? mod; // CommonJS package: the API is on `default` or on the namespace, depending on the loader
  wp.setVapidDetails(process.env.VAPID_SUBJECT!, process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  try {
    await wp.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, { TTL: 86_400, timeout: 8000 });
    return { ok: true };
  } catch (e) {
    const err = e as { statusCode?: number; message?: string };
    return { ok: false, status: err.statusCode ?? 0, message: String(err.message ?? "push failed").slice(0, 200) };
  }
};

let transport: PushTransport = webPushTransport;
/** Tests only. Call with no argument to restore the real one. */
export function setPushTransport(t?: PushTransport) {
  transport = t ?? webPushTransport;
}

// ---- subscriptions ----------------------------------------------------------------------------------

/**
 * The browsers' push services. A subscription endpoint is a URL our server will POST to, so an arbitrary one would let a signed-in user aim the
 * server at any address. Only https endpoints on the known services are accepted.
 */
const PUSH_SERVICES: { host: RegExp; path: RegExp }[] = [
  { host: /^fcm\.googleapis\.com$/i, path: /^\/(fcm\/send|wp)\// },
  { host: /^updates\.push\.services\.mozilla\.com$/i, path: /^\/wpush\/v[12]\// },
  { host: /^web\.push\.apple\.com$/i, path: /^\/./ },
  { host: /^[a-z0-9-]+\.notify\.windows\.com$/i, path: /^\// },
];
export function validEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return endpoint.length <= 1000 && u.protocol === "https:" && !u.username && !u.password && !u.port && PUSH_SERVICES.some((s) => s.host.test(u.hostname) && s.path.test(u.pathname));
  } catch {
    return false;
  }
}

const b64url = /^[A-Za-z0-9_-]{16,200}$/;

export async function saveSubscription(db: DB, userId: string, input: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }, userAgent = "") {
  const { endpoint } = input;
  const p256dh = input.keys?.p256dh;
  const auth = input.keys?.auth;
  if (typeof endpoint !== "string" || !validEndpoint(endpoint) || typeof p256dh !== "string" || !b64url.test(p256dh) || typeof auth !== "string" || !b64url.test(auth)) {
    throw new UserError("That subscription is not valid.");
  }
  const ua = userAgent.slice(0, 200);
  // The same browser signing in as someone else takes the device over (the endpoint is unique), so alerts follow the current login only.
  await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint, p256dh, auth, userAgent: ua })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh, auth, userAgent: ua, failures: 0 } });
  // Keep the newest devices only.
  await db.execute(sql`
    delete from push_subscriptions where user_id = ${userId}::uuid and id not in (
      select id from push_subscriptions where user_id = ${userId}::uuid order by created_at desc, id desc limit ${MAX_DEVICES_PER_USER})`);
}

export async function removeSubscription(db: DB, userId: string, endpoint: string) {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

export async function deviceCount(db: DB, userId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  return r.n;
}

// ---- enqueue (called inside the publishing transaction) ------------------------------------------------

/** One job per publication. `eventIds` are the notification events it wrote (a bulk change writes one per batch). The key is the first event's id, so it is unique per publication. */
export async function enqueuePush(tx: DB, eventIds: string[]) {
  if (!eventIds.length || !pushEnabled()) return;
  await enqueue(tx, { kind: "push", key: `push:${eventIds[0]}`, payload: { eventIds }, maxAttempts: 5 });
}

// ---- the job ------------------------------------------------------------------------------------------

/** One pending delivery per device of anyone with an unread row on these events. The device count, not the recipient count, drives the size. */
async function createDeliveries(db: DB, groupKey: string, eventIds: string[]) {
  const ids = sql.join(eventIds.map((i) => sql`${i}::uuid`), sql`, `);
  await db.execute(sql`
    insert into push_deliveries (group_key, subscription_id, title, body)
    select ${groupKey}, ps.id,
           case when x.n = 1 then x.title else x.n || ' updates for you' end,
           case when x.n = 1 then left(x.body, 140) else left(x.title, 140) end
    from push_subscriptions ps
    join (
      select r.user_id, count(distinct r.event_id)::int as n, min(e.title) as title, min(e.body) as body
      from notification_recipients r
      join notification_events e on e.id = r.event_id
      where r.event_id in (${ids}) and r.user_id is not null and r.read_at is null
        and r.user_id in (select user_id from push_subscriptions)
      group by r.user_id
    ) x on x.user_id = ps.user_id
    on conflict (group_key, subscription_id) do nothing`);
}

type Pending = { id: string; subscriptionId: string; title: string; body: string; attempts: number; endpoint: string; p256dh: string; auth: string; url: string };
type Tally = { sent: number; failed: number; gone: number; retry: number };

async function pendingBatch(db: DB, groupKey: string, eventId: string): Promise<Pending[]> {
  // Delivery may be retried after a device changed hands or the family left the batch.
  const res = await db.execute(sql`
    select d.id, d.subscription_id as "subscriptionId", d.title, d.body, d.attempts, s.endpoint, s.p256dh, s.auth,
      case when e.live_class_id is not null and u.role = 'student' then '/classes/' || e.live_class_id else '/inbox' end as url
    from push_deliveries d join push_subscriptions s on s.id = d.subscription_id
    join users u on u.id = s.user_id and u.active and u.deleted_at is null
    join notification_events e on e.id = ${eventId}::uuid
    where d.group_key = ${groupKey} and d.status = 'pending' and d.attempts < ${PUSH_MAX_ATTEMPTS}
      and (e.live_class_id is null or exists (
        select from notification_recipients r join students st on st.id = r.student_id and st.active and st.deleted_at is null
        join ${members(sql`e.batch_id`, sql`${todayIST()}::date`)} m on m.student_id = st.id and m.branch_id = st.branch_id
        where r.event_id = e.id and r.user_id = s.user_id and st.branch_id = e.branch_id
          and ((r.role = 'student' and st.user_id = s.user_id) or (r.role = 'parent' and exists (
            select from parent_links pl where pl.student_id = st.id and pl.parent_user_id = s.user_id and pl.branch_id = st.branch_id)))
      ))
    order by d.id limit ${BATCH}`);
  return rowsOf<Pending>(res);
}

async function deliverOne(db: DB, groupKey: string, d: Pending, tally: Tally) {
  const payload = JSON.stringify({ title: d.title, body: d.body, url: d.url, tag: groupKey });
  let out: PushOutcome;
  try {
    out = await transport({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth }, payload);
  } catch (e) {
    out = { ok: false, status: 0, message: String((e as Error)?.message ?? e).slice(0, 200) };
  }
  if (out.ok) {
    tally.sent++;
    await db.execute(sql`update push_deliveries set status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = '' where id = ${d.id}::uuid`);
    await db.execute(sql`update push_subscriptions set last_success_at = now(), failures = 0 where id = ${d.subscriptionId}::uuid`);
    return;
  }
  if (out.status === 404 || out.status === 410) {
    // The browser says this device is gone for good: forget it (its delivery rows go with it).
    tally.gone++;
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, d.subscriptionId));
    return;
  }
  const attempts = d.attempts + 1;
  const giveUp = attempts >= PUSH_MAX_ATTEMPTS;
  await db.execute(
    sql`update push_deliveries set attempts = ${attempts}, status = ${giveUp ? "failed" : "pending"}, last_error = ${`${out.status || "network"}: ${out.message}`.slice(0, 200)} where id = ${d.id}::uuid`,
  );
  if (giveUp) {
    tally.failed++;
    await db.execute(sql`update push_subscriptions set failures = failures + 1 where id = ${d.subscriptionId}::uuid`);
  } else tally.retry++;
}

registerJob("push", async (db, job, ctx) => {
  const groupKey = job.key ?? `push:${job.id}`;
  const raw = (job.payload as { eventIds?: unknown }).eventIds;
  const eventIds = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  if (!eventIds.length || !pushEnabled()) return { result: { skipped: true } };
  await createDeliveries(db, groupKey, eventIds);
  const tally: Tally = { sent: 0, failed: 0, gone: 0, retry: 0 };
  const batch = await pendingBatch(db, groupKey, eventIds[0]);
  let more = batch.length === BATCH;
  for (let i = 0; i < batch.length; i += CONCURRENCY) {
    if (Date.now() > ctx.deadline) {
      more = true;
      break;
    }
    await Promise.all(batch.slice(i, i + CONCURRENCY).map((d) => deliverOne(db, groupKey, d, tally)));
  }
  // A full batch (or an out-of-time run) comes straight back for the rest; deliveries that failed this time come back after a short delay.
  if (more) return { again: 0, result: tally };
  if (tally.retry > 0) {
    const res = await db.execute(sql`select coalesce(max(attempts), 1)::int as m from push_deliveries where group_key = ${groupKey} and status = 'pending'`);
    const m = rowsOf<{ m: number }>(res)[0]?.m ?? 1;
    return { again: PUSH_RETRY_S[Math.min(m, PUSH_RETRY_S.length) - 1], result: tally };
  }
  return { result: tally };
});
