"use server";

import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { parseRange } from "@/server/analytics";
import { AnalyticsRest } from "./analytics";
import { BranchCollections, BranchDues, BranchQueue } from "./branch";
import { TeacherBatches, TeacherVoices } from "./teacher";
import { nowMinIST } from "./context";

export type Section = "charts" | "dues" | "queue" | "collections" | "batches" | "voices";

export async function loadSection(section: Section, range?: number) {
  const teacher = section === "batches" || section === "voices";
  const user = await requirePath(teacher ? "/portal" : "/dashboard");
  if (teacher && (user.role === "student" || user.role === "parent")) throw new Error("Staff only");
  const ctx = { scope: scopeOf(user), today: todayIST(), nowMin: nowMinIST() };
  switch (section) {
    case "batches": return <TeacherBatches ctx={ctx} />;
    case "voices": return <TeacherVoices ctx={ctx} />;
    case "charts": return <AnalyticsRest ctx={ctx} range={parseRange(String(range))} />;
    case "dues": return <BranchDues ctx={ctx} />;
    case "queue": return <BranchQueue ctx={ctx} />;
    case "collections": return <BranchCollections ctx={ctx} />;
    default: throw new Error("Unknown dashboard section");
  }
}
