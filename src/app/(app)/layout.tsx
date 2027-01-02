import { getDb, isDemoMode } from "@/db";
import { requirePage, scopeOf } from "@/lib/auth";
import { kickLiveChecks } from "@/server/kick";
import { can, ROLE_LABEL } from "@/lib/permissions";
import { getT } from "@/lib/locale";
import { sql } from "drizzle-orm";
import { rowsOf } from "@/server/rows";
import { pendingAdmissions } from "@/server/admissions";
import { pendingNotes as pendingNotesQuery } from "@/server/notes";
import { bellFeed, bellFeedSql, type BellFeed } from "@/server/notifications";
import { pendingRequestsSql } from "@/server/requests";
import { cookies } from "next/headers";
import { AppShell, type NavItem } from "@/components/shell";
import type { PaletteAction } from "@/components/shell/command-palette";
import { MobileShell, type Tab } from "@/components/mobile-shell";
import { AssistantDock } from "@/components/assistant-dock";
import "./signed-in.css";
import { R3_FAMILY_LINKS, type RailItem } from "@/components/family-rail";

/** Confirming a generated test runs the AI for a minute or two inside one request. */
export const maxDuration = 300;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePage();
  kickLiveChecks(scopeOf(user));
  const { t } = await getT();
  const sample = user.email?.endsWith("@demo.gauravclasses.test") ?? false;

  const db = await getDb();

  // Students and parents get the phone-first layout with a bottom tab bar.
  if (user.role === "student" || user.role === "parent") {
    const tabs: Tab[] =
      user.role === "student"
        ? [
            { href: "/home", label: t("tab.home"), icon: "home", match: ["/home"] },
            { href: "/timetable", label: "Timetable", icon: "timetable", match: ["/timetable", "/calendar/week"] },
            { href: "/learn", label: t("tab.learn"), icon: "learn", match: ["/learn"] },
            { href: "/learn/tests", label: t("tab.tests"), icon: "tests", match: ["/learn/tests"] },

            { href: "/learn/attendance", label: t("tab.attendance"), icon: "attendance", match: ["/learn/attendance"] },
          ]
        : [
            { href: "/home", label: t("tab.home"), icon: "home", match: ["/home"] },
            { href: "/timetable", label: "Timetable", icon: "timetable", match: ["/timetable", "/calendar/week"] },
            { href: "/parent/attendance", label: t("tab.attendance"), icon: "attendance", match: ["/parent/attendance"] },
            { href: "/parent/fees", label: t("tab.fees"), icon: "fees", match: ["/parent/fees"] },
            { href: "/parent/results", label: t("tab.results"), icon: "results", match: ["/parent/results"] },
          ];
    // Desktop menu: the phone tabs plus the pages that a phone reaches from the home screen.
    const rail: RailItem[] =
      user.role === "student"
        ? [...tabs.map((x) => ({ href: x.href, label: x.label, icon: x.icon })), { href: "/learn/fees", label: t("tab.fees"), icon: "fees" as const }, { href: "/classes", label: "Live classes", icon: "classes" as const }, { href: "/learn/notes", label: "My notes", icon: "notes" as const }, { href: "/requests", label: "Requests", icon: "requests" as const }, { href: "/inbox", label: "Inbox", icon: "inbox" as const }, ...R3_FAMILY_LINKS]
        : [...tabs.map((x) => ({ href: x.href, label: x.label, icon: x.icon })), { href: "/requests", label: "Requests", icon: "requests" as const }, { href: "/inbox", label: "Inbox", icon: "inbox" as const }, ...R3_FAMILY_LINKS];
    return (
      <MobileShell initial={await bellFeed(db, user.id)} tabs={tabs} rail={rail} user={{ name: user.name, roleLabel: ROLE_LABEL[user.role] }} labels={{ tagline: sample ? "Sample data" : "", signOut: t("common.signOut"), menu: t("common.menu") }}>
        {children}
        {can(user.role, "assistant.use") && <AssistantDock name={user.name} role={user.role} />}
      </MobileShell>
    );
  }

  const scope = scopeOf(user);

  // Use the same permission and visibility predicates as the individual queues.
  const badges = await db.execute(sql`
    select row_to_json(f) as inbox,
      ${can(user.role, "admissions.manage") ? pendingAdmissions(db, scope) : sql`0`} as admissions,
      ${can(user.role, "notes.review") ? pendingNotesQuery(db, scope) : sql`0`} as notes,
      ${can(user.role, "requests.decide") ? sql`(${pendingRequestsSql(scope)})` : sql`0`} as requests
    from (${bellFeedSql(user.id)}) f`);
  const [{ admissions: pending, notes: pendingNotes, requests: pendingRequests, inbox }] =
    rowsOf<{ admissions: number; notes: number; requests: number; inbox: Omit<BellFeed, "userId"> }>(badges);
  const feed = { ...inbox, userId: user.id };
  const defaultRail = (await cookies()).get("gc_nav")?.value === "rail";
  const items: NavItem[] = [];
  if (can(user.role, "dashboard.view")) items.push({ href: "/dashboard", label: t("nav.dashboard"), icon: "dashboard", section: t("nav.section.manage") });
  if (can(user.role, "admissions.manage")) items.push({ href: "/admissions", label: t("nav.admissions"), icon: "admissions", section: t("nav.section.manage"), badge: pending });
  if (can(user.role, "students.view")) items.push({ href: "/students", label: t("nav.students"), icon: "students", section: t("nav.section.academic") });
  if (can(user.role, "batches.view")) items.push({ href: "/batches", label: t("nav.batches"), icon: "batches", section: t("nav.section.academic") });
  if (can(user.role, "programmes.view")) items.push({ href: "/programmes", label: t("nav.programmes"), icon: "programmes", section: t("nav.section.academic") });
  if (can(user.role, "attendance.mark")) items.push({ href: "/attendance", label: t("nav.attendance"), icon: "attendance", section: t("nav.section.academic") });
  if (can(user.role, "timetable.view")) items.push({ href: "/timetable", label: t("nav.timetable"), icon: "timetable", section: t("nav.section.academic") });
  if (can(user.role, "content.manage")) items.push({ href: "/content", label: t("nav.content"), icon: "content", section: t("nav.section.academic") });
  if (can(user.role, "tests.manage")) items.push({ href: "/tests", label: t("nav.tests"), icon: "tests", section: t("nav.section.academic") });
  if (can(user.role, "imports.manage")) items.push({ href: "/imports", label: t("nav.imports"), icon: "imports", section: t("nav.section.manage") });
  if (can(user.role, "fees.view")) items.push({ href: "/fees", label: t("nav.fees"), icon: "fees", section: t("nav.section.money") });
  if (can(user.role, "reports.view")) items.push({ href: "/reports", label: t("nav.reports"), icon: "reports", section: t("nav.section.money") });
  if (can(user.role, "announcements.manage")) items.push({ href: "/announcements", label: t("nav.announcements"), icon: "announcements", section: t("nav.section.communicate") });
  if (can(user.role, "inbox.view")) items.push({ href: "/inbox", label: t("nav.inbox"), icon: "inbox", section: t("nav.section.communicate"), badge: feed.unread });
  if (can(user.role, "requests.decide")) items.push({ href: "/approvals", label: t("nav.approvals"), icon: "approvals", section: t("nav.section.communicate"), badge: pendingRequests });
  if (can(user.role, "notifications.view")) items.push({ href: "/notifications", label: t("nav.notifications"), icon: "notifications", section: t("nav.section.communicate") });
  if (can(user.role, "notes.review")) items.push({ href: "/notes", label: t("nav.notes"), icon: "notes", section: t("nav.section.communicate"), badge: pendingNotes });
  if (can(user.role, "syllabus.manage")) items.push({ href: "/syllabus", label: t("nav.syllabus"), icon: "syllabus", section: t("nav.section.academic") });
  if (can(user.role, "feedback.view")) items.push({ href: "/feedback", label: t("nav.feedback"), icon: "feedback", section: t("nav.section.communicate") });
  if (can(user.role, "brief.manage")) items.push({ href: "/brief", label: "Daily brief", icon: "ai", section: t("nav.section.communicate") });
  if (can(user.role, "assistant.use")) items.push({ href: "/assistant", label: "Ask AI", icon: "ai", section: t("nav.section.communicate") });
  if (can(user.role, "ai.manage")) items.push({ href: "/ai", label: t("nav.ai"), icon: "ai", section: t("nav.section.system") });
  if (can(user.role, "branches.view")) items.push({ href: "/centre", label: t("nav.centre"), icon: "branches", section: t("nav.section.system") });
  if (can(user.role, "staff.view")) items.push({ href: "/staff", label: t("nav.staff"), icon: "staff", section: t("nav.section.system") });
  if (can(user.role, "backup.export")) items.push({ href: "/backup", label: t("nav.backup"), icon: "backup", section: t("nav.section.system") });
  if (can(user.role, "system.view")) items.push({ href: "/system", label: t("nav.system"), icon: "system", section: t("nav.section.system") });
  if (can(user.role, "audit.view")) items.push({ href: "/audit", label: t("nav.audit"), icon: "audit", section: t("nav.section.system") });
  if (can(user.role, "calendar.view")) items.push({ href: "/calendar", label: "Calendar", icon: "calendar", section: t("nav.section.academic") });
  if (can(user.role, "homework.view")) items.push({ href: "/homework", label: "Homework", icon: "homework", section: t("nav.section.academic") });
  if (can(user.role, "remarks.view")) items.push({ href: "/remarks", label: "Remarks", icon: "remarks", section: t("nav.section.academic") });
  if (can(user.role, "documents.view")) items.push({ href: "/documents", label: "Documents", icon: "documents", section: t("nav.section.manage") });
  if (can(user.role, "wins.view")) items.push({ href: "/wins", label: "Wins", icon: "wins", section: t("nav.section.communicate") });
  if (can(user.role, "contacts.view")) items.push({ href: "/contacts", label: "Contacts", icon: "contacts", section: t("nav.section.communicate") });
  if (can(user.role, "portal.view")) items.push({ href: "/portal", label: t("nav.portal"), icon: "portal", section: t("nav.section.manage") });
  if (can(user.role, "live.view")) items.push({ href: "/live", label: "Live dashboard", icon: "live", section: "Overview" });
  if (can(user.role, "live.host")) items.push({ href: "/classes", label: "Live classes", icon: "classes", section: "Academics" });

  if (can(user.role, "store.read")) items.push({ href: "/products", label: "Store", icon: "store", section: "Money" });
  if (can(user.role, "store.manage")) items.push({ href: "/orders", label: "Orders", icon: "orders", section: "Money" }, { href: "/bills", label: "Bills", icon: "bills", section: "Money" });
  if (can(user.role, "plan.manage")) items.push({ href: "/plan", label: "Centre plan", icon: "plan", section: t("nav.section.manage") });

  // Use one order for desktop, the phone sheet and keyboard navigation.
  const sections = {
    Overview: ["/dashboard", "/brief", "/portal", "/live", "/assistant", "/plan"],
    People: ["/students", "/admissions", "/approvals"],
    Money: ["/fees", "/orders", "/bills", "/products", "/reports"],
    Academics: ["/attendance", "/timetable", "/classes", "/batches", "/tests", "/homework", "/content"],
    Messages: ["/inbox", "/announcements", "/notifications"],
    More: ["/calendar", "/programmes", "/syllabus", "/notes", "/remarks", "/feedback", "/documents", "/wins",
      "/contacts", "/staff", "/centre", "/imports", "/ai", "/backup", "/system", "/audit"],
  };
  const order = Object.values(sections).flat();
  for (const item of items) item.section = Object.entries(sections).find(([, paths]) => paths.includes(item.href))?.[0] ?? "More";
  items.sort((a, b) => order.indexOf(a.href) - order.indexOf(b.href));
  // Command palette quick actions for this role. The first is the primary one (Enter runs it); N makes a new student.
  const actions: PaletteAction[] = [
    ...(can(user.role, "fees.collect") ? [{ href: "/fees/collect", label: "Collect fees" }] : []),
    ...(can(user.role, "attendance.mark") ? [{ href: "/attendance", label: "Mark attendance" }] : []),
    ...(can(user.role, "students.manage") ? [{ href: "/students/new", label: "New student", key: "n" }] : []),
    ...(can(user.role, "announcements.manage") ? [{ href: "/announcements", label: "Post a notice", key: "p" }] : []),
    ...(can(user.role, "tests.manage") ? [{ href: "/tests/new", label: "New test", key: "t" }] : []),
    ...(can(user.role, "admissions.manage") ? [{ href: "/admissions", label: "Review admissions", key: "a" }] : []),
  ];

  // Phone tab bar: the pages this role opens most; everything else is under "More".
  const favourites = can(user.role, "dashboard.view") ? ["/dashboard", "/students", "/fees", "/attendance"] : ["/portal", "/attendance", "/timetable", "/classes"];
  const tabs = favourites.map((h) => items.find((i) => i.href === h)).filter((i): i is NavItem => !!i).map((i) => ({ href: i.href, label: i.label, icon: i.icon }));
  return (
    <AppShell
      assistant={can(user.role, "assistant.use") && <AssistantDock name={user.name} role={user.role} />}
      items={items}
      tabs={tabs}
      canSearch={can(user.role, "students.view") || can(user.role, "batches.view")}
      actions={actions}
      defaultRail={defaultRail}
      initial={feed}
      user={{ name: user.name, roleLabel: ROLE_LABEL[user.role] }}
      demo={isDemoMode() || sample}
      labels={{ tagline: t("app.tagline"), signOut: t("header.signOut"), openMenu: t("header.openMenu"), closeMenu: t("header.closeMenu") }}
    >
      {children}
    </AppShell>
  );
}
