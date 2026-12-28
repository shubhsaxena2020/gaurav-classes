"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Sparkles } from "lucide-react";
import type { Role } from "@/lib/permissions";
import { Dialog } from "@/components/ui/dialog";

const AssistantChat = dynamic(() => import("./assistant").then(m => m.AssistantChat), {
  loading: () => <p role="status">Opening chat…</p>,
});

export function AssistantDock(viewer: { name: string; role: Role }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => {
    function toggle(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && path !== "/assistant") {
        e.preventDefault();
        setOpen(o => !o);
      }
    }
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [path]);

  if (path === "/assistant") return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} data-testid="assistant-open" title="Ask AI (Ctrl+J)" aria-keyshortcuts="Control+j"
      className="no-print fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-20 inline-flex min-h-12 items-center gap-2 rounded-full border border-brand/20 bg-surface px-4 text-sm font-bold text-brand shadow-pop hover:bg-brand-tint lg:right-6 lg:bottom-6">
      <Sparkles className="size-5" aria-hidden /> Ask AI
    </button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Ask AI" side="right" className="w-full max-w-none rounded-none sm:w-[min(34rem,96vw)] sm:rounded-l-2xl">
      <div onClick={e => { if ((e.target as Element).closest("a")) setOpen(false); }}>
        {open && <AssistantChat compact {...viewer} />}
      </div>
    </Dialog>
  </>;
}
