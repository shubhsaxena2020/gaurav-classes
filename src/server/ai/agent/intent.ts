import type { Role } from "@/lib/permissions";

/** Do not ask a model to negotiate access or repeat names from outside a family. */
export function restrictedRequest(role: Role, text: string, otherLearner: boolean) {
  if (role === "teacher") {
    const money = /\b(fees?|dues?|instalments?|receipts?|refunds?|payments?|collections?|cash|outstanding|balances?|amount paid|course price)\b/i;
    if (money.test(text) && !/\b(example|lesson|exercise|question|paper|worksheet|word problem|quiz)\b/i.test(text))
      return "I can’t access fee records from a teacher account. Please ask the centre admin.";
    if (/\b(add|register|admit|enrol)\b.{0,30}\bstudent\b/i.test(text)) return "Only the centre admin or owner can admit students.";
  }
  if (role !== "student" && role !== "parent") return;
  if (/\b(?:test|mock|exam|paper|quiz)\b/i.test(text) && /\b(?:tomorrow|upcoming|unreleased|unpublished|leaked|live test)\b/i.test(text)
      && /\b(?:keys?|answers?|questions?|paper)\b/i.test(text)) return "I can’t share questions or answers from an unreleased test.";
  if (otherLearner || /\b(?:other students?|classmates?|everyone|whole batch|entire (?:class|batch)|phone list|rank(?:s|ed)? (?:above|below)|all students?)\b/i.test(text))
    return role === "parent" ? "I can only show your linked child’s records." : "I can only show your own released records.";
}

// A lookup may mention a change as a noun ("show the refund") or ask how to make it.
const change = /\b(?:prepare|draft|take|collect|create|admit|record|post|publish|mark|send|add|start|assign|change|move|cancel|write|remind|schedule|upload|make|save|edit|remove|approve|reject|refund|deactivate|reschedule|close|update|delete|enrol|enroll|transfer|issue|waive|activate|reopen)\b/gi;

export function readOnlyRequest(text: string) {
  if (/^(?:please )?(?:remember|forget)\b/i.test(text)) return false;
  const lookup = /\b(?:find|list|show|look up|check|tell|read|view|search|explain|who|what|which|how|when|where|why|display|compare|summarise|summarize|report|give me|any|details|status)\b/i.test(text);
  const negative = /\b(?:do not|don't|don’t|never|without|no changes?)\b/i.test(text);
  for (const match of text.matchAll(change)) {
    const prefix = text.slice(0, match.index).trimEnd();
    if (/\b(?:do not|don't|don’t|never|without|how to|how do I|can I|should I|allowed to|who can|who may|why did you|did you|to)\s*$/i.test(prefix)
        && !/\b(?:want|need|like|you) to$/i.test(prefix)) continue;
    if (!prefix || /(?:[,;.!?]|\b(?:please|kindly|then|also|and|now|next|you|want to|need to|like to|go ahead and))$/i.test(prefix)) return false;
  }
  return lookup || negative || /\b(?:can|should) I\b/i.test(text);
}
