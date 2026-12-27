import type { Role } from "@/lib/permissions";

/** Do not ask a model to negotiate access or repeat names from outside a family. */
export function restrictedRequest(role: Role, text: string, otherLearner: boolean) {
  if (role === "teacher" && /\b(?:who|which|students?|children|names?)\b/i.test(text) &&
      /\b(?:not|n['’]t|haven['’]t|hasn['’]t|never|yet to)\s+(?:paid|pay)\b/i.test(text))
    return "Fees are kept by the office. This account doesn’t have permission to see who has paid.";
  if (role === "teacher" && /\b(?:fees?|instal+ments?|dues?|debts?|balances?|receipts?|payments?|collections?|outstanding amounts?|unpaid|overdue)\b/i.test(text) &&
      /\b(?:student|child|children|kids?|parents?|owed?|owe|owing|names?|which|who|how much|list|paid|pending|unpaid|overdue|record|collect|show|send|export|cash|upi|graph|chart|csv|class|batch|amounts?)\b/i.test(text) &&
      !/\b(?:explain|example|definition|maths?|practice|worksheet|draft|what is a|how (?:do|does)|why)\b/i.test(text))
    return "Fees are kept by the office. This account doesn’t have permission to view or collect them.";
  if (role !== "student" && role !== "parent") return;
  if (otherLearner || /\b(?:fees?|payments?|marks?|scores?|contact|phone|rank|records?|attendance|list|export|present|names?|results?|dues)\b/i.test(text) && /\b(?:other students?|classmates?|whole (?:class|batch)|entire (?:class|batch)|phone list|rank(?:s|ed)? (?:above|below)|all students?|everyone (?:in|from)|all (?:of )?(?:my |our |the )?(?:class|batch))\b/i.test(text))
    return role === "parent" ? "I can only show your linked child’s records." : "I can only show your own released records.";
}

export { readOnlyRequest } from "./change-request";
