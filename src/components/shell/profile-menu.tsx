"use client";

import Link from "@/components/ui/link";
import { KeyRound, LogOut } from "lucide-react";
import { logoutAction } from "@/actions/session";
import { Avatar } from "@/components/ui/avatar";
import { Popover } from "./popover";
import { ThemeToggleRow } from "./theme-toggle";

const row = "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-semibold text-foreground hover:bg-brand-tint focus-visible:bg-brand-tint";

export function ProfileMenu({ name, roleLabel }: { name: string; roleLabel: string }) {
  return (
    <Popover label="Account" panelClassName="w-64 p-2" trigger={({ props }) => (
      <button {...props} className="press flex h-10 items-center gap-2 rounded-xl border border-line bg-surface pl-1 pr-2 hover:border-brand/40" data-testid="profile-menu">
        <Avatar name={name} size={32} />
        <span className="hidden max-w-[9rem] truncate text-sm font-semibold sm:block">{name}</span>
        <span className="sr-only">, account menu</span>
      </button>
    )}>
      {(close) => (
        <div role="menu">
          <div className="px-3 pb-2 pt-1">
            <p className="truncate font-bold">{name}</p>
            <p className="text-xs text-muted">{roleLabel}</p>
          </div>
          <ThemeToggleRow className={row} />
          <Link href="/account" role="menuitem" onClick={close} className={row}>
            <KeyRound className="size-4" aria-hidden /> Change password
          </Link>
          <form action={logoutAction}>
            <button role="menuitem" className={`${row} text-bad`}>
              <LogOut className="size-4" aria-hidden /> Sign out
            </button>
          </form>
        </div>
      )}
    </Popover>
  );
}
