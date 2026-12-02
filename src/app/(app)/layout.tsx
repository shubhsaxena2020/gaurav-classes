import { getDb, isDemoMode } from "@/db";
import { requirePage, scopeOf, selectedBranchId } from "@/lib/auth";
import { can, ROLE_LABEL } from "@/lib/permissions";
import { t } from "@/lib/i18n";
import { listBranches } from "@/server/branches";
import { inScope, narrow } from "@/server/scope";
import { countPendingRequests } from "@/server/admissions";
import { AppShell, type NavItem } from "@/components/shell";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePage();
  const scope = scopeOf(user);
  const db = await getDb();
  const branches = await listBranches(db, scope);
  const picked = await selectedBranchId();
  const selected = picked && inScope(scope, picked) ? picked : null;

  const pending = can(user.role, "admissions.manage") ? await countPendingRequests(db, narrow(scope, selected)) : 0;
  const items: NavItem[] = [];
  if (can(user.role, "dashboard.view")) items.push({ href: "/dashboard", label: t("nav.dashboard"), icon: "dashboard", section: t("nav.section.manage") });
  if (can(user.role, "admissions.manage")) items.push({ href: "/admissions", label: t("nav.admissions"), icon: "admissions", section: t("nav.section.manage"), badge: pending });
  if (can(user.role, "students.view")) items.push({ href: "/students", label: t("nav.students"), icon: "students", section: t("nav.section.academic") });
  if (can(user.role, "batches.view")) items.push({ href: "/batches", label: t("nav.batches"), icon: "batches", section: t("nav.section.academic") });
  if (can(user.role, "programmes.view")) items.push({ href: "/programmes", label: t("nav.programmes"), icon: "programmes", section: t("nav.section.academic") });
  if (can(user.role, "attendance.mark")) items.push({ href: "/attendance", label: t("nav.attendance"), icon: "attendance", section: t("nav.section.academic") });
  if (can(user.role, "timetable.view")) items.push({ href: "/timetable", label: t("nav.timetable"), icon: "timetable", section: t("nav.section.academic") });
  if (can(user.role, "content.manage")) items.push({ href: "/content", label: t("nav.content"), icon: "content", section: t("nav.section.academic") });
  if (can(user.role, "learn.view") && user.role === "student") items.push({ href: "/learn", label: t("nav.learn"), icon: "learn", section: t("nav.section.manage") });
  if (can(user.role, "fees.view")) items.push({ href: "/fees", label: t("nav.fees"), icon: "fees", section: t("nav.section.money") });
  if (can(user.role, "branches.view")) items.push({ href: "/branches", label: t("nav.branches"), icon: "branches", section: t("nav.section.system") });
  if (can(user.role, "staff.view")) items.push({ href: "/staff", label: t("nav.staff"), icon: "staff", section: t("nav.section.system") });
  if (can(user.role, "audit.view")) items.push({ href: "/audit", label: t("nav.audit"), icon: "audit", section: t("nav.section.system") });
  if (can(user.role, "portal.view")) items.push({ href: "/portal", label: t("nav.portal"), icon: "portal", section: t("nav.section.manage") });

  return (
    <AppShell
      items={items}
      user={{ name: user.name, roleLabel: ROLE_LABEL[user.role] }}
      branches={branches.filter((b) => b.active).map((b) => ({ id: b.id, name: b.name }))}
      selected={selected}
      showSwitcher={can(user.role, "dashboard.view") && branches.length > 1}
      demo={isDemoMode()}
      labels={{ tagline: t("app.tagline"), allBranches: t("header.allBranches"), signOut: t("header.signOut") }}
    >
      {children}
    </AppShell>
  );
}
