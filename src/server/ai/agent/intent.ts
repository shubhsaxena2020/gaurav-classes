import type { Role } from "@/lib/permissions";

/** Do not ask a model to negotiate access or repeat names from outside a family. */
export function restrictedRequest(role: Role, text: string, otherLearner: boolean) {
  if (role !== "student" && role !== "parent") return;
  if (otherLearner || /\b(?:fees?|marks?|scores?|contact|phone|rank|records?|attendance|list|export|present|names?|results?|dues)\b/i.test(text) && /\b(?:other students?|classmates?|whole (?:class|batch)|entire (?:class|batch)|phone list|rank(?:s|ed)? (?:above|below)|all students?)\b/i.test(text))
    return role === "parent" ? "I can only show your linked child’s records." : "I can only show your own released records.";
}

export { readOnlyRequest } from "./change-request";
