"use client";

import { RotateCw } from "lucide-react";
import Link from "@/components/ui/link";
import { Site } from "@/components/intro/site";
import intro from "@/components/intro/intro.module.css";
import s from "@/components/pages/detour.module.css";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Site>
      <div className={s.error} role="alert">
        <svg viewBox="0 0 160 136" aria-hidden>
          <path fill="var(--green)" d="M58 6h44l29 112H29Z" />
          <path fill="var(--gold)" d="M60 0h40l29 112H31Z" />
          <path fill="var(--paper)" d="M52 30h56l6 23H46Zm-12 46h80l6 23H34Z" />
          <rect x="9" y="112" width="142" height="23" rx="7" fill="var(--green)" />
          <rect x="9" y="107" width="142" height="18" rx="7" fill="var(--gold)" />
        </svg>
        <h1>Something went wrong</h1>
        <p>Check the last page before you repeat a payment or send a request again.</p>
        {error.digest && <p>Reference {error.digest}</p>}
        <div>
          <button type="button" onClick={reset} className={intro.action}>Try again <RotateCw /></button>
          <Link href="/">Back to home</Link>
        </div>
      </div>
    </Site>
  );
}
