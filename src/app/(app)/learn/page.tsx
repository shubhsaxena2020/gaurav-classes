import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BookOpenCheck, ChevronRight } from "lucide-react";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { monthOf, myAttendance, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { studentBatches } from "@/server/content";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "My learning" };
export const dynamic = "force-dynamic";

export default async function LearnPage() {
  const user = await requirePath("/learn");
  if (user.role !== "student") redirect("/content");
  const db = await getDb();
  const [list, att] = await Promise.all([studentBatches(db, user.id), myAttendance(db, user.id, monthOf(todayIST()))]);
  return (
    <>
      <PageHeader title="My learning" subtitle="Videos, notes and practice sheets for your batches." />
      {!list.length ? (
        <EmptyState title="You are not enrolled in a batch yet" body="Once the centre enrols you, your lectures and notes appear here." />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {list.map((b) => {
            const a = att.find((x) => x.batchId === b.id);
            return (
              <li key={b.id}>
                <Card className="flex h-full flex-col gap-3 p-5">
                  <div className="flex items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                      <BookOpenCheck className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <h2 className="truncate text-base font-bold">{b.name}</h2>
                      {a && a.percent !== null ? (
                        <p className="mt-0.5">
                          <Badge tone={a.percent < LOW_ATTENDANCE_PERCENT ? "bad" : "ok"} className="tabular">
                            Attendance this month {a.percent}%
                          </Badge>
                        </p>
                      ) : (
                        <p className="text-xs text-muted">No attendance marked this month</p>
                      )}
                    </div>
                  </div>
                  <LinkButton href={`/learn/${b.id}`} className="mt-auto">
                    Open <ChevronRight className="size-4" aria-hidden />
                  </LinkButton>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
