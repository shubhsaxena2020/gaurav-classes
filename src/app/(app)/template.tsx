import { ViewTransition } from "react";

/**
 * A template (unlike a layout) mounts again on every navigation. Wrapped in a ViewTransition so the old page cross-fades
 * into the new one where the browser supports it; elsewhere the page just appears. It fetches nothing, so status codes are untouched.
 */
export default function Template({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransition>
      <div>{children}</div>
    </ViewTransition>
  );
}
