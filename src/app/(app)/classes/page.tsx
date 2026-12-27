import { cookies, headers } from "next/headers";
import { kickDrain } from "@/server/kick";
import { JoinMeeting } from "@/components/live/join";
import { redirect } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { requirePath, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { indiaTime } from "@/lib/live";
import { formatDate, todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { workableBatches } from "@/server/access";
import { createRoom, listRooms, RunningClass, savedMeetings } from "@/server/live-classes";
import { liveFeed } from "@/server/live-events";
import { listOccurrences } from "@/server/occurrences";
import { inLiveWindow } from "@/lib/dashboard-math";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";
import { FeedRefresh } from "@/components/live/feed";
import { NewClass } from "./new-class";

async function create(_: { error?: string }, data: FormData) {
  "use server";
  let id: string;
  try {
    const user = await requirePerm("live.host");
    const origin = new URL(process.env.LIVE_ORIGIN || (await headers()).get("origin")!).origin;
    id = await createRoom(await getDb(), scopeOf(user), Object.fromEntries(data), origin);
    kickDrain();
    (await cookies()).set("gc-teach-" + user.id, String(data.get("provider") ?? data.get("source")), { httpOnly: true, sameSite: "lax", path: "/classes", maxAge: 31536000 });
  } catch (e) {
    if (e instanceof RunningClass) return { error: e.message, roomId: e.roomId };
    if (e instanceof UserError || e instanceof AuthzError) return { error: e.message };
    throw e;
  }
  redirect("/classes/" + id);
}

export default async function Classes({ searchParams }: { searchParams: Promise<{ slot?: string }> }) {
  const s = scopeOf(await requirePath("/classes"));
  const db = await getDb();
  const { slot } = await searchParams;
  const staff = can(s.role, "live.host");
  const today = todayIST();
  const [events, rooms, batches, slots] = await Promise.all([liveFeed(db, s), listRooms(db, s), workableBatches(db, s),
    slot && staff ? listOccurrences(db, s, { from: today, to: today, limit: 200 }) : []]);
  const last = (await cookies()).get("gc-teach-" + s.userId)?.value;
  const saved = staff ? await savedMeetings(db, s) : [];
  const initial = last && ["meet", "zoom", "youtube", "board"].includes(last) ? last : "board";
  const current = slots.find(o => o.id === slot && o.live && o.status !== "completed" && inLiveWindow(o));
  const existing = current && rooms.find(r => r.occurrenceId === current.id);
  if (existing) redirect("/classes/" + existing.id);
  const inProgress = rooms.filter(r => r.startedAt && !r.endedAt);
  const options = batches.filter(b => b.active && (!slot || b.id === current?.batchId)).map(({ id, name }) => ({ id, name }));
  return <>
    <PageHeader title="Live classes" subtitle={isDemoMode() || process.env.DEMO_PILOT === "1" ? "Sample classes · India time" : "India time"} />
    <FeedRefresh cursor={events[0]?.id ?? 0} />
    <div className="grid items-start gap-3 sm:gap-5 lg:grid-cols-5">
      {staff && <Card className="p-4 sm:p-5 lg:col-span-2 lg:row-span-2">
        {options.length ? <NewClass request={crypto.randomUUID()} action={create} saved={saved} initial={initial} batches={options} slot={current?.id} subject={current?.subject} /> : "Choose an active batch or a class starting within 30 minutes."}
        {s.role === "super_admin" && <aside className="mt-5 border-t border-line pt-4 text-sm">
          <h3 className="font-bold">Connect Zoom or Google account</h3>
          <p className="mt-1 text-muted">Automatic meeting creation is not connected. Needs the centre&apos;s account. Links work without it.</p>
        </aside>}
      </Card>}
      {!rooms.length && <p className="lg:col-span-3">No classes yet.</p>}
      {[inProgress, rooms.filter(r => !r.startedAt || r.endedAt)].map((group, i) => group.length > 0 && (
      <div key={i} className={"space-y-3 " + (staff ? "lg:col-span-3" : "lg:col-span-5") + (i === 0 && !slot ? " max-lg:order-first" : "")}>
        {group.map(r => <Card key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div className="min-w-0">
            <Badge tone={r.endedAt ? "neutral" : r.startedAt ? "brand" : "ok"}>{r.endedAt ? "Ended" : r.startedAt ? "Live now" : "Scheduled"}</Badge>
            <h2 className="my-1 text-xl font-bold wrap-anywhere">{r.title}</h2>
            <p className="text-sm text-muted">{r.batch} · {formatDate(todayIST(r.plannedAt))} · {indiaTime(r.startedAt ?? r.plannedAt)}</p>
          </div>
          {!staff && r.provider && r.startedAt && !r.endedAt ? <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <JoinMeeting id={r.id} provider={r.provider} />
            <LinkButton variant="ghost" href={"/classes/" + r.id}>Class companion</LinkButton>
          </div> : <LinkButton href={"/classes/" + r.id} variant={r.startedAt && !r.endedAt ? "primary" : "secondary"}>{r.endedAt ? "Review" : r.startedAt ? "Join class" : "Open room"}</LinkButton>}
        </Card>)}
      </div>))}
    </div>
  </>;
}
