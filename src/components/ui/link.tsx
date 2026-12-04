import NextLink from "next/link";
import type { ComponentProps } from "react";

/**
 * App-wide link. Identical to next/link except that prefetching is OFF unless a caller asks for it.
 * Why: with the default (auto) every link in the viewport prefetches its route, and the sidebar alone fired ~40 server renders
 * on each page load, so a real click queued behind them. The sidebar opts into hover/focus-intent prefetch instead (see shell.tsx).
 */
export default function Link({ prefetch = false, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...props} />;
}
