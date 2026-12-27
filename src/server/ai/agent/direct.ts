import type { Role } from "@/lib/permissions";
import type { ToolCall } from "./llm";

// Navigation alone has a deterministic target. All questions use the shared planner.
export function directReads(text: string, role: Role): ToolCall[] {
  const learner = role === "student" || role === "parent";
  const call = (name: string, args: object): ToolCall => ({ id: crypto.randomUUID(), type: "function",
    function: { name, arguments: JSON.stringify(args) } });
  if (role === "student" && /\b(?:take|give|sit|attempt|start)\s+(?:(?:a|an|my|the|this|online|practice|mock)\s+)*(?:exam|test|quiz)\b/i.test(text) &&
      !/\b(?:answers?|key|paper|tomorrow|question|rules|syllabus|prepare|should|before|after|how|why|when|if)\b/i.test(text))
    return [call("open_page", { page: "learn/tests" })];
  const page = /^(?:please )?(?:open|go to|take me to) (?:my |the )?([a-z]+)(?: page)?[.!]?$/i.exec(text)?.[1]?.toLowerCase();
  if (page) {
    const pages: Record<string, string> = learner ? { fees: "statement", timetable: "calendar", tests: "learn/tests", notes: "learn/notes" } : {};
    return [call("open_page", { page: pages[page] ?? page })];
  }
  return [];
}
