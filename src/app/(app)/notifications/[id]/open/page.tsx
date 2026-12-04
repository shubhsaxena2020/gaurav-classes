import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { redirect } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { isUuid } from "@/server/access";
import { sentWhatsappLink } from "@/server/notifications";
import { narrow } from "@/server/scope";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Opening WhatsApp" };
export const dynamic = "force-dynamic";

/**
 * Where a WhatsApp tap lands once it is recorded: it moves on to the wa.me chat by itself (and has a plain link if the browser does not).
 * Only reads: opening or reloading this page never records or sends anything, and it shows nothing for a family that was not marked sent.
 */
export default async function OpenWhatsappPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ student?: string }> }) {
  const { id } = await params;
  const { student } = await searchParams;
  const user = await requirePath("/notifications");
  const back = `/notifications/${id}`;
  if (!isUuid(id) || !student || !isUuid(student)) redirect("/notifications");
  const db = await getDb();
  const found = await sentWhatsappLink(db, narrow(scopeOf(user), await selectedBranchId()), id, student);
  if (!found) redirect(back);
  return (
    <>
      <meta httpEquiv="refresh" content={`0;url=${found.link}`} />
      <PageHeader title="Opening WhatsApp" subtitle={`Message for ${found.name}. Marked as sent by ${found.sentByName || "staff"}.`} />
      <div className="flex flex-wrap items-center gap-3">
        <a href={found.link} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-ok px-4 text-sm font-bold text-white" data-testid="wa-open">
          <MessageCircle className="size-4" aria-hidden /> Open WhatsApp
        </a>
        <Link href={back} prefetch={false} className="text-sm font-bold text-brand hover:underline">
          Back to the list
        </Link>
      </div>
    </>
  );
}
