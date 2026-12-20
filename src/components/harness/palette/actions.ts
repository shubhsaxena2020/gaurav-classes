/**
 * Command-palette entries for the harness (WP-10, reduced). Pure and client-safe. A skill appears only for roles that hold the
 * permission the launcher already demands (`skillsFor`), and every entry is a plain link into the workspace: the form there, and
 * the Confirm card after it, remain the only way anything starts or is saved. Callers add these only when the harness is available.
 */
import type { Role } from "@/lib/permissions";
import { skillsFor } from "@/components/harness/workspace/skills";

export type HarnessPaletteAction = { href: string; label: string };

export function harnessPaletteActions(role: Role | null | undefined): HarnessPaletteAction[] {
  return [...skillsFor(role).map((s) => ({ href: `/harness?skill=${s.id}`, label: `Start: ${s.title}` })), { href: "/harness/runs", label: "Open runs board" }];
}
