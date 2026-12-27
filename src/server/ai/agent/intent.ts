// A lookup may mention a change as a noun ("show the refund") or ask how to make it.
const change = /\b(?:prepare|draft|take|collect|create|admit|record|post|publish|mark|send|add|start|assign|change|move|cancel|write|remind|schedule|upload|make|save|edit|remove|approve|reject|refund|deactivate|reschedule|close|update|delete|enrol|enroll|transfer|issue|waive|activate|reopen)\b/gi;

export function readOnlyRequest(text: string) {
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
