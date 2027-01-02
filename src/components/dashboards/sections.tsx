"use server";

import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { parseRange } from "@/server/analytics";
import { AnalyticsRest } from "./analytics";
import { BranchCollections, BranchDues, BranchQueue } from "./branch";
import { nowMinIST } from "./context";

export type Section = "charts" | "dues" | "queue" | "collections";

export async function loadSection(section: Section, range?: number) {
  const user = await requirePath("/dashboard");
  const ctx = { scope: scopeOf(user), today: todayIST(), nowMin: nowMinIST() };
  switch (section) {
    case "charts": return <AnalyticsRest ctx={ctx} range={parseRange(String(range))} />;
    case "dues": return <BranchDues ctx={ctx} />;
    case "queue": return <BranchQueue ctx={ctx} />;
    case "collections": return <BranchCollections ctx={ctx} />;
    default: throw new Error("Unknown dashboard section");
  }
}
