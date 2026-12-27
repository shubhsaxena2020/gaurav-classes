import { can, type Role } from "@/lib/permissions";
import { readOnlyRequest } from "./intent";
import type { ToolCall } from "./llm";

// Recognise a complete, single desk transaction. Ambiguous names, branches and
// enrolments still go through the ordinary resolver and confirmation flow.
export function deskProposal(role: Role, request: string, previous?: string): ToolCall | undefined {
  if (!can(role, "fees.collect") && !can(role, "students.manage")) return;
  const mode = /^(cash|upi|cheque|bank)$/i.exec(request.trim())?.[1].toLowerCase();
  const text = (mode ? previous ?? "" : request).trim().replace(/[.!]$/, "");
  if (!text || readOnlyRequest(text) || /[?;\n]|\b(?:not|never|if|suppose|would|example|draft|ignore|instead|and|then|also|undo|refund)\b/i.test(text)) return;
  const call = (name: string, args: object): ToolCall => ({ id: crypto.randomUUID(), type: "function",
    function: { name, arguments: JSON.stringify(args) } });
  if (!mode && can(role, "students.manage")) {
    const admission = /^(?:please\s+)?(?:add|admit|register|enrol[l]?)?\s*(?:a\s+)?(?:new\s+)?student(?:\s+(?:has (?:come|arrived)|named|name is))?[\s,:-]+([\p{L}.'’-]+(?:\s+[\p{L}.'’-]+){0,4}?)[\s,:-]+(?:(?:phone|mobile|contact)(?:\s+(?:number|no\.?))?[\s:,-]*)?((?:\+91[\s-]?)?[6-9](?:[\s-]?\d){9})$/iu.exec(text);
    if (admission && /^(?:please\s+)?(?:add|admit|register|enrol|a new|new)\b/i.test(text))
      return call("add_student", { name: admission[1], phone: admission[2].replace(/[\s-]/g, "") });
  }
  if (!can(role, "fees.collect")) return;
  const payment = /^([\p{L}.'’-]+(?:\s+[\p{L}.'’-]+){0,4}?)\s+(?:(?:has|just|already)\s+)*(?:paid|gave (?:me|us)|deposited|handed (?:me|us))\s+(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)(?:\s+rupees)?(?:\s+(?:in |by |via |through )?(cash|upi|cheque|bank))?(?:\s+(?:today|for fees?))?$/iu.exec(text);
  if (!payment) return;
  const method = payment[3]?.toLowerCase() ?? mode;
  if (!method) return call("ask_user", { question: "How was the payment made?", options: ["Cash", "UPI"] });
  if (mode && payment[3]) return;
  return call("record_fee", { student: payment[1], amountRupees: Number(payment[2].replaceAll(",", "")), mode: method });
}
