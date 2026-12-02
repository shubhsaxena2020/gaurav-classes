import { Badge } from "@/components/ui";

const TONE = { review: "warn", running: "brand", done: "ok", failed: "bad", cancelled: "neutral" } as const;
const LABEL = { review: "Waiting for you", running: "Running", done: "Finished", failed: "Stopped", cancelled: "Cancelled" } as const;

export function ImportStatusBadge({ status }: { status: string }) {
  return <Badge tone={TONE[status as keyof typeof TONE] ?? "neutral"}>{LABEL[status as keyof typeof LABEL] ?? status}</Badge>;
}
