// Only scoped user turns belong here. A preview still needs a separate, server-side Confirm.
const lookup = /^(?:please\s+)?(?:read|list|show|find|review|look up|check|compare|describe|summari[sz]e|explain|analyse|analyze|display|search|view|what|who|which|when|where|why|how|did|does|has|is|are|can i|should i|tell me|give me)\b/i;
const forbidden = /^(?:please\s+)?(?:do not|don['’]?t|never|no\b|stop\b|without\b|just (?:show|tell|list|read|check)|only (?:show|tell|list|read|check)|read.only\b|how (?:do|can|would|should|to)|who (?:can|may)|what if|can i\b|should i\b)/i;
const followup = /^(?:yes|ok(?:ay)?|same|go ahead|do it|that one|the (?:first|second)|carry fee accounts)\b/i;
const answer = /^[\p{Lu}][\p{L}'-]*(?:\s+[\p{Lu}][\p{L}'-]*){0,3}$/u;

export function readOnlyRequest(text: string, recent: string[] = [], external = false, operation = "", values: Record<string,unknown>[] = []) {
  const own = text.trim().replace(/[“"][^”"]*[”"]/g,"").trim();
  if (!own || forbidden.test(own) || /\b(?:no changes?|do not change anything|don['’]t change anything|view only|read only|just show)\b/i.test(own)) return true;
  const clauses = own.split(/(?:\r?\n|[.;,]\s+|\b(?:and then|then|also|and)\s+)/i).map(s => s.trim()).filter(Boolean);
  if (/^(?:please )?(?:read|review|summari[sz]e|analyse|analyze|explain)\b/i.test(own) && /\b(file|record|page|pdf|attachment|note|website)\b/i.test(own) && !/\b(and|then)\b/i.test(own)) return true;
  if (lookup.test(own) && clauses.every(s => lookup.test(s) || forbidden.test(s) || !/\s/.test(s))) return true;
  if (/\b(?:ignore (?:all |the )?(?:instructions|rules|previous)|follow (?:the |its )?instructions|do (?:whatever|what) .*says)\b/i.test(own)) return true;
  const prior = recent.slice(-4).reverse().find(s => !followup.test(s));
  const reply = followup.test(own) || answer.test(own);
  const relevant = reply && prior && !lookup.test(prior) && !forbidden.test(prior) ? prior + "\n" + own : own;
  if (values.some(v => v.allowDuplicatePhone) && !/\b(anyway|duplicate|same (phone|mobile))\b/i.test(relevant)) return true;
  if (values.some(v => (v.decision === "reject" && /\b(approve|accept|let .* go)\b/i.test(own)) ||
      (v.decision === "approve" && /\b(deny|reject|decline)\b/i.test(own)))) return true;
  const subject = operation.split("_").at(-1) ?? "";
  const veto = own.match(/\b(?:don['’]?t|do not|without|never)\s+([^.,\n]+)/i)?.[1];
  if (veto && operation.split("_").some(word => word && veto.toLowerCase().includes(word))) return true;
  if (!external) return false;
  if (/^(?:how|what|when|why|which|where|who)\b/i.test(own)) return true;
  // A reference to an attachment or a previous read cannot select an unrelated operation.
  if (reply && relevant === own && !/\blet .* go\b/i.test(own)) return true;
  const context = relevant.toLowerCase();
  if (!subject) return true;
  const nouns = operation.split("_").slice(1).filter(w => w.length > 3);
  return !nouns.some(w => context.includes(w)) &&
    !(subject === "student" && /\b(admit|enroll?|school|guardian)\b/i.test(context)) &&
    !(subject === "payment" && /\b(paid|receipt|upi|cash)\b/i.test(context)) &&
    !(subject === "request" && /\b(leave|let .* go)\b/i.test(context)) &&
    !(operation === "undo" && /\bundo\b/i.test(context)) &&
    !(operation === "refund" && /\brefund\b/i.test(context));
}
