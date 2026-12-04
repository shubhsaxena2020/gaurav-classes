"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { FileText, Layers, Moon, Search, UserRound, Zap } from "lucide-react";
import { paletteSearchAction, type SearchHit } from "@/actions/search";
import { cn } from "@/lib/utils";
import { toggleTheme } from "./theme-toggle";

export type PaletteItem = { href: string; label: string; section: string };
/** A role-aware quick action. The first one in the list is the primary call to action: it is highlighted when the palette opens, so Enter runs it. `key` is an optional single-letter shortcut that works while the search box is empty. */
export type PaletteAction = { href: string; label: string; key?: string };

const item = "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm data-[selected=true]:bg-brand-tint";
const group = "px-1 pb-1 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-muted";

/** Ctrl/Cmd+K (or the small header button): quick actions for the role, every page it may open, and, from 2 letters, students and batches by name or phone. Built on cmdk. */
export function CommandPalette({ pages, actions, canSearch }: { pages: PaletteItem[]; actions: PaletteAction[]; canSearch: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [res, setRes] = React.useState<{ q: string; hits: SearchHit[] }>({ q: "", hits: [] });
  const router = useRouter();
  const seq = React.useRef(0);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    document.addEventListener("keydown", onKey);
    document.addEventListener("gc:palette", onOpen);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("gc:palette", onOpen);
    };
  }, []);

  React.useEffect(() => {
    if (!open || !canSearch || q.trim().length < 2) return;
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      const hits = await paletteSearchAction(q).catch(() => []);
      if (mine === seq.current) setRes({ q, hits });
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, canSearch]);

  const wanted = open && canSearch && q.trim().length >= 2;
  const busy = wanted && res.q !== q;
  const hits = wanted && res.q === q ? res.hits : [];
  const close = () => {
    setOpen(false);
    setQ("");
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      label="Search pages, students and batches"
      overlayClassName="fixed inset-0 z-[80] bg-black/40"
      contentClassName="fixed left-1/2 top-[10vh] z-[81] w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
      onKeyDown={(e) => {
        // Single-key shortcuts only while the search box is empty (so typing a name is never hijacked mid-word).
        if (q || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        const a = actions.find((x) => x.key && x.key.toLowerCase() === e.key.toLowerCase());
        if (a) {
          e.preventDefault();
          go(a.href);
        }
      }}
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <Command.Input
          autoFocus
          value={q}
          onValueChange={setQ}
          aria-label="Search pages, students and batches"
          placeholder={canSearch ? "Jump to a page, or find a student or batch" : "Jump to a page"}
          className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
        />
        {busy && <span className="spinner size-4 rounded-full border-2 border-line border-t-brand" aria-hidden />}
      </div>
      <Command.List className="max-h-[50vh] overflow-y-auto p-2" aria-label="Results">
        <Command.Empty className="px-3 py-8 text-center text-sm text-muted">{busy ? "Searching..." : "No match. Try a name or phone number."}</Command.Empty>
        {actions.length > 0 && (
          <Command.Group heading="Quick actions" className={group}>
            {actions.map((a, i) => (
              <Command.Item key={a.href} value={`${a.label} quick action`} keywords={[a.label]} onSelect={() => go(a.href)} className={item}>
                <span className="grid size-7 place-items-center rounded-md bg-surface-2 text-muted">
                  <Zap className="size-3.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{a.label}</span>
                {i === 0 && !q ? <kbd className="rounded border border-line bg-surface-2 px-1.5 text-[11px] font-semibold text-muted">Enter</kbd> : a.key ? <kbd className="rounded border border-line bg-surface-2 px-1.5 text-[11px] font-semibold uppercase text-muted">{a.key}</kbd> : null}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {hits.length > 0 && (
          <Command.Group heading="Students and batches" forceMount className={group}>
            {hits.map((h) => (
              <Command.Item key={`${h.kind}${h.id}`} value={`${h.kind}-${h.id}`} forceMount onSelect={() => go(h.href)} className={item}>
                <span className="grid size-7 place-items-center rounded-md bg-surface-2 text-muted">{h.kind === "student" ? <UserRound className="size-3.5" aria-hidden /> : <Layers className="size-3.5" aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{h.title}</span>
                  <span className="block truncate text-xs text-muted">{h.sub}</span>
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group heading="Pages" className={group}>
          {pages.map((p) => (
            <Command.Item key={p.href} value={`${p.label} ${p.section}`} onSelect={() => go(p.href)} className={item}>
              <span className="grid size-7 place-items-center rounded-md bg-surface-2 text-muted">
                <FileText className="size-3.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{p.label}</span>
              <span className="text-xs text-muted">{p.section}</span>
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Appearance" className={group}>
          <Command.Item value="Switch between light and dark theme appearance" onSelect={() => { toggleTheme(); close(); }} className={item}>
            <span className="grid size-7 place-items-center rounded-md bg-surface-2 text-muted">
              <Moon className="size-3.5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">Switch between light and dark</span>
          </Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}

export const openPalette = () => document.dispatchEvent(new Event("gc:palette"));

/** The small header button that opens the palette; shows the shortcut for the platform (Ctrl K, or the command key on a Mac). */
export function PaletteButton({ className }: { className?: string }) {
  const mac = React.useSyncExternalStore(
    () => () => {},
    () => /Mac|iPhone|iPad/i.test(navigator.platform),
    () => false,
  );
  return (
    <button type="button" onClick={openPalette} aria-label={`${mac ? "⌘K" : "Ctrl K"}: quick actions and find`} className={cn("press inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted hover:border-brand/40 hover:text-foreground", className)} data-testid="palette-open">
      <Search className="size-4" aria-hidden />
      <kbd className="font-sans text-[11px] font-semibold">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}
