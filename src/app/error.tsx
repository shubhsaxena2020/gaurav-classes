"use client";

import Link from "@/components/ui/link";
import { buttonClass } from "@/components/ui";

/** Shown when a page or an action fails in a way the app did not expect (a database blip, a refused action without its own form message). */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-md text-center" role="alert">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">Error</p>
        <h1 className="mt-2 text-2xl font-extrabold tracking-tight">Something went wrong</h1>
        <p className="mt-2 text-sm text-muted">The action did not go through. Nothing half-finished was saved. Check the page you came from, then try again.</p>
        {error.digest && <p className="mt-2 text-xs text-muted">Reference: {error.digest}</p>}
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button type="button" onClick={reset} className={buttonClass("primary", "md")}>
            Try again
          </button>
          <Link href="/" className={buttonClass("secondary", "md")}>
            Back to home
          </Link>
        </div>
      </div>
    </main>
  );
}
