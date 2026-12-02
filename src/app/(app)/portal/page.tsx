import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarDays, ClipboardCheck, ClipboardList, Library, Megaphone, NotebookPen } from "lucide-react";
import { requirePath } from "@/lib/auth";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

const TEACHER_LINKS = [
  { href: "/attendance", label: "Mark attendance", body: "Today's classes, one tap per absentee.", Icon: ClipboardCheck },
  { href: "/timetable", label: "My timetable", body: "Your weekly classes.", Icon: CalendarDays },
  { href: "/content", label: "Content library", body: "Add videos, notes and DPPs to your batches.", Icon: Library },
  { href: "/tests", label: "Tests", body: "Question bank, build tests and see results.", Icon: ClipboardList },
  { href: "/announcements", label: "Announcements", body: "Post a notice to your batch and share it on WhatsApp.", Icon: Megaphone },
  { href: "/notes", label: "Student notes", body: "Review notes students want to share with the batch.", Icon: NotebookPen },
] as const;

/** Teachers get their quick links here. Students and parents have their own home, a zero-JavaScript page at /home. */
export default async function PortalPage() {
  const user = await requirePath("/portal");
  if (user.role === "student" || user.role === "parent") redirect("/home");
    return (
      <>
        <h1 className="text-2xl font-extrabold tracking-tight">Welcome, {user.name.split(" ")[0]}</h1>
        <p className="mb-6 mt-1 text-sm text-muted">Signed in as Teacher.</p>
        <ul className="grid max-w-3xl gap-3 sm:grid-cols-2">
          {TEACHER_LINKS.map(({ href, label, body, Icon }) => (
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
      </>
    );
}
