import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { workableBatch } from "@/server/access";

export default async function BatchContentPage({ params }: { params: Promise<{ batchId: string }> }) {
  const user = await requirePath("/content");
  const { batchId } = await params;
  if (!await workableBatch(await getDb(), scopeOf(user), batchId)) notFound();
  redirect("/content?class=" + batchId);
}
