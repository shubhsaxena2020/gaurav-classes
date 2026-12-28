import { getDb } from "@/db";
import { listRooms } from "@/server/live-classes";
import type { Scope } from "@/server/scope";
import { HostStart } from "./host-start";

export async function HostClasses({ scope }: { scope: Scope }) {
  const rooms = await listRooms(await getDb(), scope);
  return rooms.filter(r => r.managed && r.hostId === scope.userId && !r.startedAt && !r.endedAt
    && +r.plannedAt <= Date.now() + 30 * 60000).map(r =>
    <section key={r.id} className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-brand-tint p-4">
      <div><strong className="block wrap-anywhere">{r.title}</strong>{r.batch} · YouTube Live</div>
      <HostStart id={r.id} />
    </section>);
}
