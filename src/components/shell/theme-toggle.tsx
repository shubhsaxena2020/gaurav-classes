"use client";

import { useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";
import { THEME_COOKIE } from "@/lib/theme";

const listeners = new Set<() => void>();
function currentTheme(): "light" | "dark" {
  const set = document.documentElement.dataset.theme;
  if (set === "light" || set === "dark") return set;
  return "light"; // no choice made: the red and white light theme is the default (the OS setting is not followed)
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Flips light/dark. The choice is kept in a cookie for a year on this device; with no choice the light theme is used. */
export function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next === "dark" ? "#111113" : "#ffffff");
  listeners.forEach((l) => l());
}

export function useTheme() {
  return useSyncExternalStore(subscribe, currentTheme, () => "light" as const);
}

export function ThemeToggleRow({ className }: { className?: string }) {
  const theme = useTheme();
  return (
    <button type="button" role="menuitem" onClick={toggleTheme} className={className} data-testid="theme-toggle" data-theme-now={theme}>
      {theme === "dark" ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}
