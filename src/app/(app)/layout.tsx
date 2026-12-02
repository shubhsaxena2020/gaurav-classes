import { getDb, isDemoMode } from "@/db";
import { requirePage, scopeOf, selectedBranchId } from "@/lib/auth";
import { can, ROLE_LABEL } from "@/lib/permissions";
import { t } from "@/lib/i18n";
import { listBranches } from "@/server/branches";
import { inScope } from "@/server/scope";
import { AppShell, type NavItem } from "@/components/shell";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePage();
  const scope = scopeOf(user);
  const db = await getDb();
  const branches = await listBranches(db, scope);
  const picked = await selectedBranchId();
  const selected = picked && inScope(scope, picked) ? picked : null;

  const items: NavItem[] = [];
  if (can(user.role, "dashboard.view")) items.push({ href: "/dashboard", label: t("nav.dashboard"), icon: "dashboard", section: t("nav.section.manage") });
  if (can(user.role, "branches.view")) items.push({ href: "/branches", label: t("nav.branches"), icon: "branches", section: t("nav.section.manage") });
  if (can(user.role, "staff.view")) items.push({ href: "/staff", label: t("nav.staff"), icon: "staff", section: t("nav.section.manage") });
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
