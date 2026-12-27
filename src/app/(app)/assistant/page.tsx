import type { Metadata } from "next";
import { requirePath } from "@/lib/auth";
import { AssistantChat } from "@/components/assistant";

export const metadata: Metadata = { title: "Ask AI" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function AssistantPage() {
  const user = await requirePath("/assistant");
  return <AssistantChat name={user.name} role={user.role} />;
}
