import { canAccessPath, type Role } from "@/lib/permissions";
import type { TurnCard } from "@/server/ai/agent/loop";

export function allowedPage(role: Role, href: string) {
  if (!/^\/(?!\/)/.test(href) || /[\\\s]|%2f|%5c/i.test(href)) return false;
  const path = new URL(href, "https://local.invalid").pathname;
  return path === href.split(/[?#]/)[0] && canAccessPath(role, path);
}

export function nextButtons(role: Role, cards: TurnCard[], items: string[]) {
  // Core sends only the labels of registered steps. Leave tool selection to chooseStep.
  const links = cards.filter(c => c.type === "link" && allowedPage(role, c.href));
  return [...new Set(items)].flatMap(label => {
    if (/^Open /i.test(label)) {
      const href = "/" + label.slice(5).toLowerCase();
      return allowedPage(role, href) && !links.some(c => c.type === "link" && c.href === href) ? [{ label, href }] : [];
    }
    if (cards.some(c => c.type === "choices" && c.options.includes(label))) return [];
    if (label === "Make a PDF" && cards.some(c => c.type === "report" && c.source)) return [];
    return [{ label, href: "" }];
  }).slice(0, Math.max(0, 3 - links.length));
}
