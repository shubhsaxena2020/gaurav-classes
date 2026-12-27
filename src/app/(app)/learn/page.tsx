import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { todayIST } from "@/lib/money";
import { monthOf, myAttendance } from "@/server/attendance";
import { studentContext } from "@/server/access";
import { studentLibraries } from "@/server/content";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { StudentMaterial } from "@/components/student-material";

export const metadata = { title: "My study material" };
export const dynamic = "force-dynamic";

export default async function LearnPage({ searchParams }: { searchParams: Promise<{ class?: string }> }) {
  const user = await requirePath("/learn");
  if (user.role !== "student") redirect("/content");
  const { t } = await getT();
  const db = await getDb();
  const ctx = await studentContext(db, user.id);
  const filter = (await searchParams).class;
  if (filter && !ctx?.batchIds.includes(filter)) notFound();
  const [list, att] = await Promise.all([ctx ? studentLibraries(db, user.id, ctx) : [], myAttendance(db, user.id, monthOf(todayIST()))]);
  return <>
    <PageHeader title={t("learn.title")} subtitle={t("learn.subtitle")} actions={<LinkButton variant="secondary" href="/learn/notes">My notes</LinkButton>} />
    {!list.length ? <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} /> :
      <StudentMaterial initial={filter ?? ""} list={list.map(l => ({ ...l, attendance: att.find(a => a.batchId === l.batch.id)?.percent }))} />}
  </>;
}
