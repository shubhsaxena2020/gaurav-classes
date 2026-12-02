import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { getStudent } from "@/server/students";
import { StudentForm } from "@/components/academic-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit student" };
export const dynamic = "force-dynamic";

export default async function EditStudentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/students");
  if (!can(user.role, "students.manage")) redirect("/forbidden");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  const student = await getStudent(db, scope, id);
  if (!student) notFound();
  const branches = await listBranches(db, scope);
  return (
    <>
      <PageHeader title={`Edit ${student.name}`} />
      <StudentForm student={student} branches={branches.map((b) => ({ id: b.id, name: b.name }))} />
    </>
  );
}
