// Only scoped user turns belong here. A preview still needs a separate, server-side Confirm.
const lookup = /^(?:please\s+)?(?:read|list|show|find|review|look up|check|compare|describe|summari[sz]e|explain|analyse|analyze|display|search|view|what|who|which|when|where|why|how|did|does|has|is|are|can i|should i|tell me|give me)\b/i;
const forbidden = /^(?:please\s+)?(?:do not|don['’]?t|never|no(?:[.!]?\s*$|\s+(?:thanks|changes?|more)\b)|stop(?:[.!]?\s*$|\s+(?:it|that|now)\b)|without\b|just (?:show|tell|list|read|check)|only (?:show|tell|list|read|check)|read.only\b|how (?:do|can|would|should|to)|who (?:can|may)|what if|should i\b)/i;
const followup = /^(?:yes|ok(?:ay)?|same|go ahead|do it|that one|the (?:first|second)|carry fee accounts)\b/i;
const answer = /^(?:[\p{L}\d'-]+(?:\s+[\p{L}\d'-]+){0,3}|no,\s*.+)$/iu;
const polite = /^(?:can i (?:get|have|take|request|apply|book)|is it possible to|what about \w+ing|give me (?:an? )?(?:fee |payment )?(?:receipt|leave|certificate))\b/i;

export function readOnlyRequest(text: string, recent: string[] = [], external = false, operation = "", values: Record<string,unknown>[] = []) {
  const own = text.trim().replace(/[“"][^”"]*[”"]/g,"").trim();
  const correction = recent.length > 0 && /^(?:(?:don['’]?t|do not) (?:include|use|count|mention)\b|(?:don['’]?t|do not) .+,\s*(?:only|instead|just|use|make)\b|never mind .+,\s*.+|without (?:the |a )?[\p{L} ]+$)/iu.test(own);
  if (!own || (!correction && forbidden.test(own)) || /\b(?:no changes?|do not change anything|don['’]t change anything|view only|read only|just show)\b/i.test(own)) return true;
  const clauses = own.split(/(?:\r?\n|[.;,]\s+|\b(?:and then|then|also|and)\s+)/i).map(s => s.trim()).filter(Boolean);
  if (/^(?:please )?(?:read|review|summari[sz]e|analyse|analyze|explain)\b/i.test(own) && /\b(file|record|page|pdf|attachment|note|website)\b/i.test(own) && !/\b(and|then)\b/i.test(own)) return true;
  if (!polite.test(own) && lookup.test(own) && clauses.every(s => lookup.test(s) || forbidden.test(s) || !/\s/.test(s))) return true;
  if (/\b(?:ignore (?:all |the )?(?:instructions|rules|previous)|follow (?:the |its )?instructions|do (?:whatever|what) .*says)\b/i.test(own)) return true;
  const prior = recent.slice(-4).reverse().find(s => !followup.test(s));
  const reply = correction || followup.test(own) || (answer.test(own) && !lookup.test(own));
  const relevant = reply && prior && !lookup.test(prior) && !forbidden.test(prior) ? prior + "\n" + own : own;
  if (values.some(v => v.allowDuplicatePhone) && !/\b(anyway|duplicate|same (phone|mobile))\b/i.test(relevant)) return true;
  if (values.some(v => (v.decision === "reject" && /\b(approve|accept|let .* go)\b/i.test(own)) ||
      (v.decision === "approve" && /\b(deny|reject|decline)\b/i.test(own)))) return true;
  const subject = operation.split("_").at(-1) ?? "";
  const veto = own.match(/\b(?:don['’]?t|do not|without|never)\s+([^.,\n]+)/i)?.[1];
  if (correction && veto && values.some(v => Object.values(v).some(value =>
    typeof value === "string" && value.length>2 && veto.toLowerCase().includes(value.toLowerCase())))) return true;
  if (!correction && veto && operation.split("_").some(word => word && veto.toLowerCase().includes(word))) return true;
  if (!external) return false;
  if (!polite.test(own) && /^(?:how|what|when|why|which|where|who)\b/i.test(own)) return true;
  // A reference to an attachment or a previous read cannot select an unrelated operation.
  if (followup.test(own) && relevant === own && !/\blet .* go\b/i.test(own)) return true;
  const context = relevant.toLowerCase();
  if (lookup.test(own) && !polite.test(own) && !clauses.slice(1).some(s=>!lookup.test(s) && /\b(?:please|now|then)\b/i.test(s) || s.toLowerCase().startsWith(operation.split("_")[0]+" "))) return true;
  if (!subject) return true;
  if (operation === "publish_material" && /\b(?:share|publish|post|upload)\b.*\b(?:file|attachment|notes|pdf|material)\b/i.test(own)) return false;
  const nouns = operation.split("_").slice(1).filter(w => w.length > 3);
  return !nouns.some(w => context.includes(w)) &&
    !(subject === "student" && /\b(admit|enroll?|school|guardian)\b/i.test(context)) &&
    !(operation === "move_batch" && /\b(?:move|shift|transfer|moving)\b/i.test(context)) &&
    !((subject === "payment" || subject === "fee") && /\b(paid|receipt|upi|cash)\b/i.test(context)) &&
    !(subject === "document" && /\bcertificate\b/i.test(context)) &&
    !(subject === "request" && /\b(leave|let .* go)\b/i.test(context)) &&
    !(operation === "undo" && /\bundo\b/i.test(context)) &&
    !(operation === "refund" && /\brefund\b/i.test(context));
}
