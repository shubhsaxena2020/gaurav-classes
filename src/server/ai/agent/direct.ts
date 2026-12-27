import type { Role } from "@/lib/permissions";
import type { ToolCall } from "./llm";
import { todayIST } from "@/lib/money";

// Unambiguous self-service reads use the same guarded tools, without paying for
// a model to choose a page or repeat a formatted balance. Leave modifiers,
// comparisons, other people and compound requests to the planner.
export function directReads(text: string, role: Role, learner?: string, now = new Date()): ToolCall[] {
  const call = (name: string, args: object): ToolCall => ({ id: crypto.randomUUID(), type: "function",
    function: { name, arguments: JSON.stringify(args) } });
  const page = /^(?:please )?(?:open|go to|take me to) (?:my |the )?([a-z]+)(?: page)?[.!]?$/i.exec(text)?.[1]?.toLowerCase();
  if (page) {
    const pages: Record<string, string> = learner ? { fees: "statement", timetable: "calendar", tests: "learn/tests", notes: "learn/notes" } : {};
    return [call("open_page", { page: pages[page] ?? page })];
  }
  if (!learner && !/\b(?:and|then|also|compare|export|send|pdf|word|excel|month|week|last|today|yesterday)\b/i.test(text)) {
    const report = /^(?:(?:show|make|create|give)(?: me)? )?(?:a |the )?(?:(?:whole|full|complete|progress) )?report (?:of|for|on) (.+?)$|^(?:show )?(.+?)(?:'s)? (?:progress |full )?report$/i.exec(text.replace(/(?: please| pls)?[.!?]*$/i, ""));
    const name = report?.[1] ?? report?.[2];
    if (name && /^\p{Lu}[\p{L}'-]+(?: \p{Lu}[\p{L}'-]+){1,3}$/u.test(name)) return [call("person_report", { name })];
  }
  if (role === "super_admin" || role === "branch_admin") {
    if (/\bfront desk\b/i.test(text) && /\b(work|tasks?|todo)\b/i.test(text) && !/\b(and|then|also|yesterday|tomorrow)\b/i.test(text)) return [call("work_list", {})];
    const words = text.toLowerCase().replace(/[?.,!]/g, " ").trim().split(/\s+/);
    const total = /^(?:what|is|the|total|how|much|show|me|please|in|of|overall|fees?|net|balance|collections?|collected|today|aaj|cash|this|month|after|refunds|pending|overdue|outstanding|dues?|kitna|kitni|hai|aayi|rupees|ka|and|both)$/;
    if (words.every(w => total.test(w))) {
      const reads: ToolCall[] = [];
      const period = /\bmonth\b/i.test(text) ? "month" : /\b(today|aaj)\b/i.test(text) ? "day" : "";
      if (period && /\b(net|collections?|collected|aayi)\b/i.test(text)) {
        const to = todayIST(now);
        reads.push(call("query_data", { dataset: "payments", from: period === "month" ? to.slice(0, 8) + "01" : to, to,
          filters: /\bcash\b/i.test(text) ? [{ column: "mode", op: "is", value: "cash" }] : [],
          measures: [{ column: "net", fn: "sum" }] }));
      }
      if ((!period || reads.length && /\band\b/i.test(text)) && !/\bcash\b/i.test(text)) {
        const measures = ["balance", "overdue"].filter(k => k === "balance" ? /\b(pending|outstanding|balance|dues)\b/i.test(text) : /\boverdue\b/i.test(text));
        if (measures.length) reads.push(call("query_data", { dataset: "fees", measures: measures.map(column => ({ column, fn: "sum" })) }));
      }
      return reads;
    }
  }
  if (!learner || text.length > 110 || /\d|\b(?:draft|mark|add|send|graph|chart|export|file|pdf|compare|other|class|batch|previous|last|first|latest|before|why|how to|explain|plan|practice|save|test paper|due date)\b/i.test(text)) return [];
  const request = text.toLowerCase().replace(/[?.,!]/g, " ");
  if (/\b(?:progress|results?|report)\b/.test(request) && !/\b(?:fees?|attendance|homework|subject|topic|marks|rank)\b/.test(request))
    return [call("person_report", { name: learner, kind: "student" })];
  const simple = /^(?:my|me|i|we|our|the|child(?:'s)?|son|daughter|beti|mera|meri|what(?:'s)?|is|are|have|do|any|please|pls|show|tell|find|much|how|and|both|in|for|this|month|ki|ka|kya|hai|batao|kitna|baaki|aur|paid|unpaid|balance|fees?|dues?|pending|attendance|homework|notes|so|far|still|amount|outstanding|left)$/;
  if (!request.trim().split(/\s+/).every(word => simple.test(word))) return [];
  const intents: string[] = [];
  if (/\b(?:fees?|balance|paid|unpaid|dues|baaki|outstanding)\b/.test(request)) intents.push("fees");
  if (/\battendance\b/.test(request)) intents.push("attendance");
  if (/\bhomework\b/.test(request)) intents.push("homework");
  if (role === "student" && /\bnotes\b/.test(request)) intents.push("notes");
  return intents.map(intent => call(role === "student" ? "study_help" : "child_progress", { intent }));
}
