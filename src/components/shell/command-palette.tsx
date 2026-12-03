"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, FileText, Layers, Moon, Search, UserRound } from "lucide-react";
import { paletteSearchAction, type SearchHit } from "@/actions/search";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { toggleTheme } from "./theme-toggle";

export type PaletteItem = { href: string; label: string; section: string };
type Row = { key: string; label: string; sub: string; icon: React.ReactNode; run: () => void };

/** Ctrl+K (or the Search button): jump to any page you may open; type 2+ letters to find students and batches by name or phone. */
export function CommandPalette({ pages, canSearch }: { pages: PaletteItem[]; canSearch: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [res, setRes] = React.useState<{ q: string; hits: SearchHit[] }>({ q: "", hits: [] });
  const [sel, setSel] = React.useState(0);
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
  const hits = res.q === q ? res.hits : [];
  const close = () => {
    setOpen(false);
    setQ("");
    setSel(0);
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };
  const needle = q.trim().toLowerCase();
  const rows: Row[] = [
    ...pages.filter((p) => !needle || p.label.toLowerCase().includes(needle)).map((p) => ({ key: `p${p.href}`, label: p.label, sub: p.section, icon: <FileText className="size-4" aria-hidden />, run: () => go(p.href) })),
    ...(q.trim().length >= 2 ? hits : []).map((h) => ({ key: `${h.kind}${h.id}`, label: h.title, sub: h.sub, icon: h.kind === "student" ? <UserRound className="size-4" aria-hidden /> : <Layers className="size-4" aria-hidden />, run: () => go(h.href) })),
    ...(!needle || "dark light theme".includes(needle) ? [{ key: "theme", label: "Switch between light and dark", sub: "Appearance", icon: <Moon className="size-4" aria-hidden />, run: () => { toggleTheme(); close(); } }] : []),
  ];
  const active = Math.min(sel, rows.length - 1);

  return (
    <Dialog open={open} onClose={close} title="Search" hideTitle className="!mt-[10vh] !mb-auto w-[min(36rem,calc(100vw-1.5rem))]">
      <div className="-mx-5 -mb-5">
        <div className="flex items-center gap-3 border-b border-line px-5 pb-3">
          <Search className="size-5 text-muted" aria-hidden />
          <input
            data-autofocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={rows[active] ? `pal-${rows[active].key}` : undefined}
            aria-label="Search pages, students and batches"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setSel((active + 1) % Math.max(rows.length, 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setSel((active - 1 + rows.length) % Math.max(rows.length, 1)));
              else if (e.key === "Enter" && rows[active]) (e.preventDefault(), rows[active].run());
            }}
            placeholder={canSearch ? "Jump to a page, or find a student or batch" : "Jump to a page"}
            className="h-9 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
          />
          {busy && <span className="spinner size-4 rounded-full border-2 border-line border-t-brand" aria-hidden />}
        </div>
        <ul id="palette-list" role="listbox" aria-label="Results" className="max-h-[50vh] overflow-y-auto p-2">
          {rows.length === 0 && <li className="px-3 py-8 text-center text-sm text-muted">{busy ? "Searching..." : "No match. Try a name or phone number."}</li>}
          {rows.map((r, i) => (
            <li key={r.key} id={`pal-${r.key}`} role="option" aria-selected={i === active} onMouseMove={() => setSel(i)} onClick={r.run} className={cn("flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5", i === active && "bg-brand-tint")}>
              <span className="grid size-8 place-items-center rounded-lg bg-surface-2 text-brand">{r.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{r.label}</span>
                <span className="block truncate text-xs text-muted">{r.sub}</span>
              </span>
              {i === active && <CornerDownLeft className="size-4 text-muted" aria-hidden />}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

export const openPalette = () => document.dispatchEvent(new Event("gc:palette"));
