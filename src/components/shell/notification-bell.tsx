"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Megaphone, X } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { Badge, Button, IconButton } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BellFeed, BellItem } from "@/server/notifications";
import { Popover } from "./popover";

export function NoticeMessage({ title, body, important }: Pick<BellItem, "title" | "body" | "important">) {
  return <article className="rounded-xl border border-line bg-surface p-4 wrap-anywhere">
    {important && <Badge tone="warn" className="mb-2">Important</Badge>}
    <h3 className="text-base font-bold">{title}</h3>
    <p className="mt-1 whitespace-pre-wrap text-sm">{body}</p>
  </article>;
}

export function useAppNotifications(initial: BellFeed) {
  const router = useRouter();
  const refresh = useCallback(() => {
    if (["/inbox", "/notices"].includes(location.pathname)) router.refresh();
  }, [router]);
  return useNotifications(initial, refresh);
}

/** One feed for the header, banner and menu badge. A write returns the next state and invalidates any older poll. */
export function useNotifications(initial: BellFeed, refresh: () => void) {
  const [feed, setFeed] = useState(initial);
  const [opened, setOpened] = useState<BellItem | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef(initial);
  const revision = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const update = useCallback((next: BellFeed) => {
    const prev = current.current;
    if (next.userId !== prev.userId || JSON.stringify(next) === JSON.stringify(prev)) return;
    const latest = next.notice;
    if (latest && latest.id !== prev.notice?.id && (!prev.items.length || Date.parse(latest.at) > Date.parse(prev.items[0].at))) {
      toast.info("New announcement · " + latest.title);
    }
    current.current = next;
    setFeed(next);
    if (next.unread !== prev.unread || next.items[0]?.id !== prev.items[0]?.id) refresh();
  }, [refresh]);

  useEffect(() => {
    let pending = false;
    const controller = new AbortController();
    let timer = 0;
    async function poll() {
      if (document.hidden || pending || controller.signal.aborted) return;
      clearTimeout(timer);
      pending = true;
      const rev = revision.current;
      try {
        if (document.querySelector("[data-live-wait]")) return;
        const res = await fetch("/api/notifications", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (res.ok) {
          const next: BellFeed = await res.json();
          if (!controller.signal.aborted && rev === revision.current) update(next);
        }
      } catch {
        // Keep the last confirmed state while offline.
      } finally {
        pending = false;
        if (!controller.signal.aborted && !document.hidden) timer = window.setTimeout(poll, 20_000);
      }
    }
    function resume() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    timer = window.setTimeout(poll, location.pathname === "/home" ? 0 : 20_000);
    if ("BroadcastChannel" in window) {
      channel.current = new BroadcastChannel("gc-inbox-" + initial.userId);
      channel.current.onmessage = resume;
    }
    const fromClass = (e: Event) => { update((e as CustomEvent<BellFeed>).detail); };
    window.addEventListener("live-bell", fromClass);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      controller.abort();
      channel.current?.close();
      window.removeEventListener("live-bell", fromClass);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [initial.userId, update]);

  async function save(item?: BellItem, dismiss = false) {
    if (busy) return;
    if (item && !dismiss) setOpened(item);
    if (item?.read) return;
    setBusy(true);
    revision.current++;
    try {
      const body = new FormData();
      if (item) body.set("id", item.id);
      else body.set("all", "1");
      if (dismiss) body.set("dismiss", "1");
      const res = await fetch("/api/notifications/read", { method: "POST", body, headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw Error();
      const next: BellFeed = await res.json();
      revision.current++;
      update(next);
      channel.current?.postMessage("refresh");
      if (!item && next.unread) toast.info("Open important announcements individually.");
    } catch {
      toast.error("Could not save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const { items, unread, notice, more } = feed;
  const bell = <Popover label="Notifications" panelClassName="w-[min(22rem,calc(100vw-1.5rem))] max-sm:fixed max-sm:top-14 max-sm:right-3" trigger={({ props }) => (
    <IconButton label={unread ? `Notifications, ${unread >= 100 ? "99+" : unread} unread` : "Notifications"} badge={unread} {...props} data-testid="bell">
      <Bell className="size-5" aria-hidden />
    </IconButton>
  )}>
    {close => <div>
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <p className="font-bold">Inbox</p>
        {unread > 0 && <button disabled={busy} onClick={() => void save()} className="text-xs font-bold text-brand hover:underline">Mark all read</button>}
      </div>
      {!items.length && <p className="px-4 py-8 text-center text-sm text-muted">You are up to date.</p>}
      <ul className="max-h-[min(22rem,55dvh)] divide-y divide-line overflow-y-auto">
        {items.map(n => <li key={n.id}>
          <button disabled={busy} onClick={() => { close(); void save(n); }} className="flex w-full gap-3 px-4 py-3 text-left hover:bg-brand-tint/60">
            <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-line" : "bg-brand")} aria-hidden />
            <span className="min-w-0">
              <span className={cn("block truncate text-sm", n.read ? "font-medium" : "font-bold")}>{n.important && "Important · "}{n.title}</span>
              <span className="block truncate text-xs text-muted">{n.body}</span>
              <span className="mt-0.5 block text-xs text-muted">{formatDateTime(new Date(n.at))}</span>
            </span>
          </button>
        </li>)}
      </ul>
      <Link href="/inbox" onClick={close} className="block border-t border-line px-4 py-3 text-center text-sm font-bold text-brand hover:bg-brand-tint/60">See all</Link>
    </div>}
  </Popover>;

  const bar = <div className="no-print">
    {notice && <aside aria-label="Unread announcement" data-testid="announcement-bar" className={cn("flex items-center gap-2 border-b border-line px-3 py-2 sm:gap-3 sm:px-6", notice.important ? "bg-warn-tint" : "bg-brand-tint")}>
      <Megaphone aria-hidden className={cn("hidden size-5 shrink-0 sm:block", notice.important ? "text-warn" : "text-brand")} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold">{notice.important && <span className="text-warn">Important · </span>}{notice.title}</p>
        <p className="truncate text-xs">{notice.body}</p>
      </div>
      {more > 0 && <Link href="/inbox" className="py-2 text-xs font-bold underline">+{more} more</Link>}
      <Button size="sm" disabled={busy} onClick={() => void save(notice)} className="h-10">Read</Button>
      {!notice.important && <IconButton label="Dismiss announcement" disabled={busy} onClick={() => void save(notice, true)}><X className="size-4" aria-hidden /></IconButton>}
    </aside>}
    <Dialog title={opened?.kind === "announcement" ? "Announcement" : "Notification"} open={!!opened} onClose={() => setOpened(null)}>
      {opened && <NoticeMessage {...opened} />}
      <div className="mt-4 flex items-center justify-between gap-2">
        <Link href="/inbox" onClick={() => setOpened(null)} className="text-sm font-bold text-brand">See all</Link>
        <Button onClick={() => setOpened(null)}>Done</Button>
      </div>
    </Dialog>
  </div>;
  return { bell, bar, unread };
}
