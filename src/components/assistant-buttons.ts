import { canAccessPath, type Role } from "@/lib/permissions";
import type { TurnCard } from "@/server/ai/agent/loop";

// Only the server's registered next steps can be sent back as one-tap requests.
const pages = ["students", "fees", "attendance", "batches", "homework", "tests", "orders"];
export function allowedPage(role: Role, href: string) {
  if (!/^\/(?!\/)/.test(href) || /[\\\s]|%2f|%5c/i.test(href)) return false;
  const path = new URL(href, "https://local.invalid").pathname;
  return path === href.split(/[?#]/)[0] && canAccessPath(role, path);
}

export function nextButtons(role: Role, cards: TurnCard[], items: string[]) {
  if (cards.some(c => ["choices", "preview", "paper", "file"].includes(c.type))) return [];
  const sources = cards.some(c => c.type === "sources");
  const links = cards.filter(c => c.type === "link" && allowedPage(role, c.href));
  return [...new Set(items)].flatMap(label => {
    const page = pages.find(p => "Open " + p[0].toUpperCase() + p.slice(1) === label);
    if (page) {
      const href = "/" + page;
      return allowedPage(role, href) && !links.some(c => c.type === "link" && c.href === href) ? [{ label, href }] : [];
    }
    if (label === "Graph it" && !cards.some(c => c.type === "chart") ||
      label === "Make a PDF" && !cards.some(c => c.type === "report" && c.source) ||
      sources && ["Find more sources", "Research Tier 2"].includes(label)) return [{ label, href: "" }];
    return [];
  }).slice(0, Math.max(0, 3 - links.length));
}
