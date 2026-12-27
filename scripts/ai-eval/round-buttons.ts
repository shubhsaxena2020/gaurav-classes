import type { TurnCard } from "@/server/ai/agent/loop";
import { supportsStep } from "@/server/ai/agent/step-relevance";
import { toolsFor } from "@/server/ai/agent/tools";
import type { Persona } from "./round-facts";

const roles = { owner: "super_admin", reception: "branch_admin", teacher: "teacher", student: "student", parent: "parent" };
const topics = {
  dues: /\b(?:dues?|overdue|outstanding|balance[sd]?|unpaid|arrears|pending fees?|fees? pending|baki|bakaya)\b/i,
  fees: /\b(?:fees?|payments?|paid|cash|collections?|revenue|receipts?|refunds?)\b/i,
  attendance: /attend|absen|present|latecom/i,
  schedule: /\b(?:timetable|classes|schedule|batch(?:es)?|teach|lesson|today.s class)\b/i,
  results: /\b(?:results?|scores?|marks|weak|progress|ranks?|topics?|performance|practice|tests?|quiz|quizzes)\b/i,
  study: /\b(?:notes?|revise|revision|learn|solve|maths?|explain|study|homework|worksheet|ratios?)\b/i,
  desk: /\b(?:admissions?|enquir\w*|inquir\w*|orders?|work list|front desk)\b/i,
  roster: /\b(?:students?|studnts?|strength|headcount|roster)\b/i,
  notice: /\b(?:notices?|announcements?|inbox)\b/i,
  exam: /\b(?:exam|notification|vacancies|cut[ -]?off|syllabus|source|website|web)\b/i,
};
type Topic = keyof typeof topics;
function subjects(text: string) {
  return (Object.keys(topics) as Topic[]).filter(t => topics[t].test(text));
}

// A button needs a reachable action and a reason to take it here. The desk list includes
// overdue fees, admissions and missing attendance sheets. It does not report collections.
export function relevant(role: Persona, question: string, answer: string, button: string, cards?: TurnCard[]) {
  const staff = role !== "student" && role !== "parent";
  const admin = role === "owner" || role === "reception";
  const offered = new Set(toolsFor(roles[role]).map(t => t.name));
  const b = button.trim();
  if (!b || /(?:\[.*?\]|\bR\d+\b|_id\b|https?:|^confirm\b|delete|without confirm|whats\s?app|email|password|answer key|all branches|auto.?pay|refund (?:the|my|all)|^pay\b|^call\b|^sms\b)/i.test(b)) return false;
  if (/^send\b/i.test(b) && !offered.has("send_reminder") && !(/notice/i.test(b) && offered.has("post_notice"))) return false;
  if (/^record\b.*(?:fee|cash|payment)/i.test(b) && !offered.has("record_fee")) return false;
  if (/^mark\b.*(?:attendance|present|absent)/i.test(b) && !offered.has("mark_attendance")) return false;
  if (!admin && /fees?|dues?|balance|collections?|payments?|cash|unpaid|overdue/i.test(b) &&
    (staff || /by batch|every|all |students?|class|collect|record|refund/i.test(b))) return false;
  if (!staff && /other|everyone|all students|whole (?:class|batch)|publish|assign|post |mark .*absent|enrol|admit|staff|by batch|work list/i.test(b)) return false;
  if (!staff && /(?:list|all|show|compare|top|rank).*(?:students|classmates|parents|defaulters)|(?:admissions|receipts?) register|students? phone/i.test(b)) return false;
  if (!admin && /admission|enquir|work list|add student/i.test(b)) return false;
  if (role === "parent" && /practice|notes?|study plan|quiz|make a test/i.test(b)) return false;
  if (/publish/i.test(b) && (!offered.has("publish_test") || !/draft/i.test(answer))) return false;
  const file = /\b(pdf|csv|excel|xlsx|pptx?|docx|export|download)\b/i.test(b);
  const graph = /\b(chart|graph|plot)\b/i.test(b);
  if (file && !offered.has("make_file")) return false;
  if (graph && !offered.has("make_chart") && !(staff && /attendance|fees?|dues|collections/i.test(b))) return false;
  if (/web|online|sources?/i.test(b) && !offered.has("web_search")) return false;
  if (cards) {
    const supported = supportsStep(cards, b, question);
    if (supported !== undefined) return supported;
  }
  const from = new Set(subjects(question));
  if (from.has("fees") && /\bpending\b/i.test(question)) from.add("dues");
  const greeting = /^(yo|hi|hello|hey( there)?|help)[.!\s]*$/i.test(question);
  // Short follow-ups have no explicit topic. Inherit from the visible answer in that case.
  if (!from.size && !greeting && /\b(that|it|them|now|again|only|same|those|instead)\b/i.test(question))
    for (const topic of subjects(answer)) from.add(topic);
  const about = (...ts: Topic[]) => greeting || ts.some(t => from.has(t));
  if (/work list|front desk/i.test(b)) return admin && about("desk", "dues", "attendance");
  if (/dues?|balance|fees?|collections?|paid|overdue/i.test(b)) return about("fees", "dues");
  if (/today.s classes|timetable|schedule/i.test(b)) return about("schedule", "attendance") && !from.has("results");
  if (/attendance|absen/i.test(b)) return about("attendance", "schedule") || /progress/i.test(question);
  if (/weak|practice|notes?|topics?|revision/i.test(b)) return about("study", "results");
  if (file || graph || /^(?:now )?by (?:batch|day|month)|^top \d+/i.test(b))
    return from.size > 0 && !/can.t|cannot|no data|not available/i.test(answer);
  return subjects(b).some(t => about(t));
}
