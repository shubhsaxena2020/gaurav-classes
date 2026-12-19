/** Who may see a run's metadata and events right now: the skill's CURRENT permission, not the one held at launch (H9-08). */
import { authorizePerm, type Authority } from "../core/contract";
import { skillById } from "@/components/harness/workspace/skills";

export function canViewRun(purpose: string, a: Pick<Authority, "role">): boolean {
  if (!purpose.startsWith("skill:")) return true; // non-skill runs are gated by assistant.use alone
  const skill = skillById(purpose.slice(6));
  return !!skill && authorizePerm(a.role, skill.perm);
}
