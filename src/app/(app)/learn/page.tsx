import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BookOpenCheck, ChevronRight } from "lucide-react";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { todayIST } from "@/lib/money";
import { monthOf, myAttendance, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { studentBatches } from "@/server/content";
import { Badge, Card, EmptyState, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "My learning" };
export const dynamic = "force-dynamic";

export default async function LearnPage() {
  const user = await requirePath("/learn");
  if (user.role !== "student") redirect("/content");
  const { t } = await getT();
  const db = await getDb();
  const [list, att] = await Promise.all([studentBatches(db, user.id), myAttendance(db, user.id, monthOf(todayIST()))]);
  return (
    <>
      <h1 className="text-2xl font-extrabold tracking-tight">{t("learn.title")}</h1>
      <p className="mb-5 mt-1 text-sm text-muted">{t("learn.subtitle")}</p>
      {!list.length ? (
        <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />
      ) : (
        <ul className="grid gap-3">
          {list.map((b) => {
            const a = att.find((x) => x.batchId === b.id);
            return (
              <li key={b.id}>
                <Card className="flex flex-col gap-3 p-4">
                  <div className="flex items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                      <BookOpenCheck className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <h2 className="break-words text-base font-bold">{b.name}</h2>
                      {a && a.percent !== null ? (
                        <p className="mt-0.5">
                          <Badge tone={a.percent < LOW_ATTENDANCE_PERCENT ? "bad" : "ok"} className="tabular">
                            {t("learn.attendanceMonth", { percent: a.percent })}
                          </Badge>
                        </p>
                      ) : (
                        <p className="text-xs text-muted">{t("learn.attendanceNone")}</p>
                      )}
                    </div>
                  </div>
                  <LinkButton href={`/learn/${b.id}`} className="h-11 w-full">
                    {t("common.open")} <ChevronRight className="size-4" aria-hidden />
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
