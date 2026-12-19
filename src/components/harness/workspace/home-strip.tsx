import Link from "next/link";
import { Sparkles } from "lucide-react";
import { executorAvailable } from "@/server/harness/runtime/wiring";
import { skillsFor } from "./skills";

/** Quick launchers on the home page (H9-26): only skills this role may use, and only when the workspace can actually run them. */
export function HarnessHomeStrip({ role }: { role: string | null | undefined }) {
  if (!executorAvailable()) return null;
  const skills = skillsFor(role as never);
  if (skills.length === 0) return null;
  return (
    <nav aria-label="Assistant skills" className="flex flex-wrap items-center gap-2" data-testid="harness-home-strip">
      <span className="flex items-center gap-1.5 text-sm font-semibold text-muted">
        <Sparkles className="size-4 text-brand" aria-hidden /> Assistant
      </span>
      {skills.map((s) => (
        <Link key={s.id} href={`/harness?skill=${s.id}`} className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-medium hover:border-brand/40 hover:bg-brand-tint">
          {s.title}
        </Link>
      ))}
    </nav>
  );
}
