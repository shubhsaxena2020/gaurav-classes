import Link from "@/components/ui/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Keyset pager for list screens: plain links (works without JavaScript). Page 1 has no cursor; "Next" carries the cursor in ?after=. */
export function Pager({ path, params, after, next }: { path: string; params?: Record<string, string | undefined>; after?: string; next: string | null }) {
  if (!after && !next) return null;
  const href = (cursor?: string) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) if (v) sp.set(k, v);
    if (cursor) sp.set("after", cursor);
    const qs = sp.toString();
    return qs ? `${path}?${qs}` : path;
  };
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-3 text-sm font-semibold" data-testid="pager">
      {after ? (
        <Link href={href()} prefetch={false} className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2 hover:border-brand hover:text-brand">
          <ChevronLeft className="size-4" aria-hidden /> First page
        </Link>
      ) : (
        <span />
      )}
      {next ? (
        <Link href={href(next)} prefetch={false} rel="next" className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2 hover:border-brand hover:text-brand" data-testid="pager-next">
          Next page <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
