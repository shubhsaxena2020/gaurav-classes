"use client";

import Link from "@/components/ui/link";
import { Bell } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconButton } from "@/components/ui/button";
import { Popover } from "./popover";

export type BellItem = { id: string; title: string; body: string; kind: string; read: boolean; when: string };

/** The real inbox feed (latest items) with the unread count; "Open inbox" goes to the full list. */
export function NotificationBell({ items, unread }: { items: BellItem[]; unread: number }) {
  return (
    <Popover label="Notifications" panelClassName="w-[min(22rem,calc(100vw-1.5rem))]" trigger={({ props }) => (
      <IconButton label={unread ? `Notifications, ${unread >= 100 ? "99+" : unread} unread` : "Notifications"} badge={unread} {...props} data-testid="bell">
        <Bell className="size-5" aria-hidden />
      </IconButton>
    )}>
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-bold">Inbox</p>
            {unread > 0 && (
              <form method="post" action="/api/notifications/read">
                <input type="hidden" name="all" value="1" />
                <input type="hidden" name="back" value="/inbox" />
                <button className="text-xs font-bold text-brand hover:underline">Mark all read</button>
              </form>
            )}
          </div>
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted">Nothing new. You are up to date.</p>
          ) : (
            <ul className="max-h-[22rem] divide-y divide-line overflow-y-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <Link href="/inbox" onClick={close} className="flex gap-3 px-4 py-3 hover:bg-brand-tint/60">
                    <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-line" : "bg-accent")} aria-hidden />
                    <span className="min-w-0">
                      <span className={cn("block truncate text-sm", n.read ? "font-medium" : "font-bold")}>{n.title}</span>
                      <span className="block truncate text-xs text-muted">{n.body}</span>
                      <span className="mt-0.5 block text-[11px] text-muted">{n.when}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/inbox" onClick={close} className="block border-t border-line px-4 py-3 text-center text-sm font-bold text-brand hover:bg-brand-tint/60">
            Open inbox
          </Link>
        </div>
      )}
    </Popover>
  );
}
