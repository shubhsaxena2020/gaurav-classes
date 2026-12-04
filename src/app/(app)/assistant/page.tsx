import type { Metadata } from "next";
import { requirePath } from "@/lib/auth";
import { AssistantChat } from "@/components/assistant";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "AI assistant" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function AssistantPage() {
  await requirePath("/assistant");
  return (
    <>
      <PageHeader title="AI assistant" subtitle="Ask for a list, a fee status or a test, or tell it what to do. It never saves anything until you press Confirm. You can open it anywhere with Ctrl+J." />
      <Card className="p-4">
        <AssistantChat />
      </Card>
    </>
  );
}
