import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, ClipboardCheck, Library, PlayCircle } from "lucide-react";
import { requirePath } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/permissions";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "My portal" };

const LINKS = {
  teacher: [
    { href: "/attendance", label: "Mark attendance", body: "Today's classes, one tap per absentee.", Icon: ClipboardCheck },
    { href: "/timetable", label: "My timetable", body: "Your weekly classes.", Icon: CalendarDays },
    { href: "/content", label: "Content library", body: "Add videos, notes and DPPs to your batches.", Icon: Library },
  ],
  student: [{ href: "/learn", label: "My learning", body: "Lectures, notes and practice sheets for your batches.", Icon: PlayCircle }],
  parent: [],
} as const;

export default async function PortalPage() {
  const user = await requirePath("/portal");
  const links = LINKS[user.role as keyof typeof LINKS] ?? [];
  return (
    <>
      <PageHeader title={`Welcome, ${user.name.split(" ")[0]}`} subtitle={`Signed in as ${ROLE_LABEL[user.role]}.`} />
      {links.length ? (
        <ul className="grid max-w-3xl gap-3 sm:grid-cols-2">
          {links.map(({ href, label, body, Icon }) => (
            <li key={href}>
              <Link href={href} prefetch={false} className="flex h-full items-start gap-3 rounded-2xl border border-line bg-surface p-5 shadow-card hover:border-brand/40">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span>
                  <span className="block font-bold">{label}</span>
                  <span className="text-sm text-muted">{body}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="max-w-xl p-6">
          <p className="text-sm font-semibold">Your child&apos;s attendance, fees and results will appear here.</p>
          <p className="mt-1 text-sm text-muted">The parent view is being built. You are signed in and your account is ready.</p>
        </Card>
      )}
    </>
  );
}
