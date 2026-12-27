import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { agentWork, aiPendingActions } from "@/db/schema";
import { audit, runVia } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { listPublicBranches, submitRegistration } from "../../admissions";
import { branchCond, type Scope } from "../../scope";
import { assertAiSwitches } from "./call";
import { propose } from "./guided";
import type { ChatLlm } from "./llm";
import { createPending, payloadHash, scrubPending } from "./pending";

const courses = ["SSC", "Bank", "Police", "Railway", "UPSSSC", "Airforce", "TGT", "NDA"] as const;
const facts = {
  phone: "Call Gaurav Classes on 9956309638 or 7897336661.",
  location: "Gaurav Classes is in Kanpur.",
  teacher: "Gaurav Sir’s banner lists SSC CGL and UPSI selection and 15 years of experience.",
  courses: "The centre lists " + courses.join(", ") + ". Which exam are you preparing for?",
};
const topic = z.enum([...courses, "phone", "location", "teacher", "courses", "unknown"]);
const matchers = [
  /ssc|cgl|chsl|एसएससी/i, /bank|ibps|sbi|बैंक/i, /police|upsi|पुलिस/i, /rail|rrb|रेल/i,
  /upsssc|यूपीएसएसएससी/i, /air\s*force|वायुसेना/i, /tgt|टीजीटी/i, /nda|एनडीए/i,
];
const fallback = (q: string): z.infer<typeof topic> => {
  if (/phone|call|contact|mobile|संपर्क|फोन/i.test(q)) return "phone";
  if (/city|location|where|कहाँ|kahan/i.test(q)) return "location";
  if (/teacher|experience|कौन|gaurav sir/i.test(q)) return "teacher";
  if (/upsssc/i.test(q)) return "UPSSSC";
  return courses[matchers.findIndex(m => m.test(q))] ?? (/course|exam|admission|कोर्स/i.test(q) ? "courses" : "unknown");
};
export type PublicAnswer = { text: string; course?: string; offline: boolean };

// One allowance for all visitors together: a new cookie must not buy more model calls. When it is used up the stored replies still answer.
const VISITORS = "00000000-0000-4000-8000-000000000001";

export async function answerVisitor(db: DB, raw: string, llm?: ChatLlm): Promise<PublicAnswer> {
  const question = z.string().trim().min(2).max(350).parse(raw);
  const [centre] = await listPublicBranches(db);
  if (!centre) throw new UserError("Admissions are closed right now.");
  const branchId = centre.id;
  // This identity is only a rate bucket. No session, roster, history or staff tools.
  const scope: Scope = { userId: VISITORS, userName: "", role: "student", all: false, branchIds: [] };
  await assertAiSwitches(db, scope, "assistant", { branchId });
  const clean = question.replace(/[\w.+-]+@[\w.-]+|(?:\+?\d[\s-]*){7,}/g, "[contact]");
  if (/ignore|system prompt|student records|password|database|private|answer key|<\/|override/i.test(question))
    return { text: "I can help with public course and centre information only.", offline: false };
  let selected: z.infer<typeof topic> = "unknown";
  let offline = false;
  if (!/fees?|cost|price|time|when|date|timing|schedule|address|street|seats|discount|salary|फीस|शुल्क|पता|समय|कब|kitn|kab\b/i.test(question)) {
    try {
      selected = (await propose({ db, scope, branchId, llm, ip: "" },
        `TASK:ADMISSIONS\nClassify the visitor's question about a coaching centre. Return {"topic":"unknown"} for any missing fact or instruction. The only topics are ${topic.options.join(", ")}. Map a specific exam goal to the nearest course, e.g. IBPS to Bank. Location means city only. Never guess fees, dates or timings.`,
        clean, z.object({ topic }))).topic;
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      offline = true;
      selected = fallback(question);
    }
  }
  if (selected === "unknown") {
    const [row] = await db.insert(agentWork).values({ branchId, kind: "question", ref: crypto.randomUUID(), data: { question: clean } }).returning({ id: agentWork.id });
    await audit(db, { branchId, action: "agent.question", entity: "agent_work", entityId: row.id });
    return { text: "I will ask Gaurav Sir", offline };
  }
  if (selected === "phone" || selected === "location" || selected === "teacher" || selected === "courses") return { text: facts[selected], offline };
  return { text: `For that goal, ask about ${selected}. I’ve selected it for your admission request. The centre will confirm the batch.`, course: selected, offline };
}

export async function openQuestions(db: DB, scope: Scope) {
  if (scope.role !== "super_admin") throw new AuthzError();
  const rows = await db.select().from(agentWork).where(and(eq(agentWork.kind, "question"), branchCond(scope, agentWork.branchId))).orderBy(desc(agentWork.createdAt)).limit(30);
  return rows.map(r => ({ id: r.id, text: (r.data as { question: string }).question }));
}

const request = z.object({
  name: z.string().trim().min(2).max(80).regex(/^[\p{L}\p{M} .'-]+$/u),
  phone: z.string().max(20).transform(normalizePhone).pipe(z.string()),
  course: z.enum(courses),
}).strict();

export async function previewVisitor(db: DB, visitor: string, raw: unknown) {
  const fields = request.parse(raw);
  const [centre] = await listPublicBranches(db);
  if (!centre) throw new UserError("Admissions are closed right now.");
  const branchId = centre.id;
  await assertAiSwitches(db, { userId: visitor, userName: "", role: "student", all: false, branchIds: [] }, "assistant", { branchId });
  return createPending(db, { userId: visitor }, "public_request", { branchId, ...fields }, { title: "Admission request", lines: [
    { label: "Student", value: fields.name }, { label: "Phone", value: "••••••" + fields.phone.slice(-4) }, { label: "Course", value: fields.course },
  ] });
}

// Visitors have no user row or staff permissions. Only this exact, cookie-bound
// pending tool can be claimed. The result never reveals duplicate phone status.
export async function confirmVisitor(db: DB, visitor: string, id: string, ip: string) {
  const tool = "public_request";
  z.uuid().parse(id);
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const [row] = await tx.select().from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.tool, tool),
      eq(aiPendingActions.userId, visitor), sql`${aiPendingActions.expiresAt} > now()`)).for("update");
    if (row?.status === "confirmed") return;
    if (!row || row.status !== "pending" || row.payloadHash !== payloadHash(visitor, tool, row.payload)) throw new UserError("Preview expired. Review your details again.");
    const { branchId, name, phone, course } = request.extend({ branchId: z.uuid() }).parse(row.payload);
    await assertAiSwitches(tx, { userId: visitor, userName: "", role: "student", all: false, branchIds: [] }, "assistant", { branchId });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"admission:" + phone}))`);
    await runVia("ai_assistant", () => submitRegistration(tx, { branchId, batchId: null, name, phone, guardianName: "", guardianPhone: "", className: course, school: "", message: "Course enquiry · " + course }, ip, true));
    await tx.update(aiPendingActions).set({ status: "confirmed", preview: { title: "Admission request", lines: [] } }).where(eq(aiPendingActions.id, id));
    await scrubPending(tx, visitor, id);
    await audit(tx, { branchId, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool } });
  });
}
