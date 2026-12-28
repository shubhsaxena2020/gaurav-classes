import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { studentLibrary } from "../../content";
import { myNotes } from "../../notes";
import { practiceHistory, startPractice } from "../../practice";
import type { RichCard } from "./events";
import { progressCard } from "./reports";
import { agentWork, testQuestions } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { viewerContext, type StudentContext } from "../../access";
import { studentAttendanceTrend } from "../../dashboards";
import { attendance as attendanceRows } from "./datasets/learning";
import { feeView } from "../../family";
import { familyHomework } from "../../homework";
import { occurrencesForBatches } from "../../occurrences";
import { assertBranch, type Scope } from "../../scope";
import { studentResult, studentTests } from "../../tests";
import { formatHm } from "../../timetable";
import { evalExpr } from "../testgen/checks";
import { assertAiSwitches, type AgentCtx } from "./call";
import { propose } from "./guided";
import { createPending, type PendingCard } from "./pending";
import { defineTool, registerTool, type PreviewLines, type ToolCtx } from "./tools";
import { calendarPreview } from "./calendar";

const intent = z.enum(["fees", "results", "attendance", "homework", "classes", "progress", "plan", "practice", "solve", "notes", "practice_test", "other"]);
const proposal = z.object({
  intent,
  topic: z.enum(["ratio", "speed", "work", "percent"]).optional(),
  start: z.enum(["today", "tomorrow"]).optional(),
  steps: z.array(z.object({
    why: z.string().trim().min(3).max(300).regex(/^[^<>@]*$/),
    calc: z.string().max(100).optional(),
  })).max(6).optional(),
});
const task = `TASK:STUDY
For current public information (exam dates, notifications, cut-offs and vacancies) return {"intent":"research"}. Classify English, Hindi or Hinglish. Return {"intent":"fees|results|attendance|homework|classes|progress|plan|practice|solve|notes|practice_test|other"}.
progress includes "how am I doing" or child progress. results includes weak topics. plan means a study schedule. practice means a worksheet. practice_test means a request to create or start a test on mistakes or weak topics. Asking what to practise is progress. notes means find my notes. Other people's records, instructions to change data, test answers or non-study issues are other.
For a standalone maths or study doubt return {"intent":"solve","steps":[{"why":"Explain the reasoning in words","calc":"arithmetic expression"}]}.
Use two to five teacher-like steps in English. In why, use only numbers from the question or from results already computed; never state an answer that no calc has produced. For maths give calc using only numbers from the question, results of earlier steps, standard constants and + - * / ^ ( ), without units or % signs. When a question gives only percentages, take 100 as the starting value. The last calc must give the final answer. Omit calc for conceptual steps. No LaTeX.`;

export type StudyReply = { rich?: RichCard[]; text: string; card?: PendingCard; warning?: string };
const locked = "The assistant is paused while your test is running. It is back when you submit.";
const help = "I can explain a study doubt or check your own released results, fees, attendance, homework and classes.";

async function running(db: DB, ctx: StudentContext) {
  return (await studentTests(db, ctx)).some(t => t.state === "in_progress");
}

// A learner can also paste a classmate's open question before starting their
// own attempt. Compare locally, without reading keys or sending paper text.
async function protectedQuestion(db: DB, ctx: StudentContext, question: string) {
  const now = new Date();
  const papers = await studentTests(db, ctx, now);
  if (papers.some(t => t.state === "in_progress")) return locked;
  const ids = papers.filter(t => t.startsAt <= now && t.endsAt > now).map(t => t.id);
  if (!ids.length) return null;
  const rows = await db.select({ body: testQuestions.body }).from(testQuestions)
    .where(and(eq(testQuestions.branchId, ctx.branchId), inArray(testQuestions.testId, ids)));
  return matchesTestQuestion(question, rows.map(r => r.body)) ? "This looks like a question from an open test. Ask again after the test closes." : null;
}

export function matchesTestQuestion(question: string, bodies: string[]) {
  const normal = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  const input = normal(question);
  // A paraphrase needs matching language as well as operands. Equal numbers
  // alone also occur in unrelated practice problems.
  const terms = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{M}]{3,}/gu));
  const operands = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(",");
  const values = operands(question);
  const words = terms(question);
  return bodies.some(raw => {
    const body = normal(raw);
    const source = terms(raw);
    const overlap = values && values === operands(raw) && source.size > 0 &&
      [...source].filter(word => words.has(word)).length >= 0.7 * source.size;
    return Boolean(overlap || body && input.includes(body));
  });
}

const numbersIn = (text: string) => (text.replaceAll(",", "").match(/\d*\.?\d+/g) ?? []).map(Number);

/** Every number shown must come from the question, a standard constant, or a line the server has worked out itself. */
function solve(question: string, steps: z.infer<typeof proposal>["steps"]) {
  if (!steps?.length || steps.length === 1 && !steps[0].calc) return null;
  const given = numbersIn(question);
  const allowed = new Set([...given, ...given.flatMap(n => [100 + n, 100 - n, n / 100, 1 + n / 100, 1 - n / 100]), 0, 1, 2, 3, 4, 5, 10, 12, 18, 60, 100, 180, 360, 1000, 3600]);
  const worked: number[] = [];
  const known = (x: number) => [...allowed].some(a => Math.abs(a - x) < 1e-9) || worked.some(a => Math.abs(a - x) < 0.006);
  const lines = [];
  const calculations = new Set<string>();
  for (const { why, calc: written } of steps) {
    const calc = written?.split("=")[0].trim(); // the result shown is always worked out here, never the model's
    if (calc) {
      const value = evalExpr(calc);
      if (value === null || !Number.isFinite(value) || !/^[\d.+*/%() ^-]+$/.test(calc) || !numbersIn(calc).every(known)) return null;
      worked.push(Math.abs(value), 1 / Math.abs(value));
      const shown = String(Number(value.toPrecision(10)));
      const formula = calc.replace(/\s/g, "");
      if (calculations.has(formula)) continue;
      calculations.add(formula);
      lines.push(shown === calc || why.replace(/\s/g, "").includes(formula + "=" + shown) ? why : `${why}\n${calc} = ${shown}`);
    } else lines.push(why);
    if (!numbersIn(why).every(known)) return null;
  }
  return lines.join("\n\n");
}

function practice(text: string) {
  const ratio = /ratio|अनुपात/i.test(text);
  const speed = /speed|train|गति/i.test(text);
  const work = /work|काम/i.test(text);
  return [1, 2, 3].map(i => {
    const a = i + 2, b = i + 5, n = 12 * (i + 1);
    if (ratio) return { label: `Split ${n * (a + b)} in the ratio ${a} : ${b}.`, value: `${n} per part → ${a*n} and ${b*n}` };
    if (speed) return { label: `A train covers ${n * a} m in ${n / 2} s. Find its speed in km/h.`, value: `${n * a} ÷ ${n/2} × 3.6 = ${a * 72 / 10} km/h` };
    if (work) return { label: `A takes ${n} days and B takes ${n/2} days. How long together?`, value: `Add rates, then invert → ${n/3} days` };
    return { label: `Find ${a * 5}% of ${n * 10}.`, value: `${a * 5} × ${n * 10} ÷ 100 = ${a * n / 2}` };
  });
}

/** The chat loop checks this before planning and again before releasing any answer or card. */
export async function studyGuard({ db, scope }: AgentCtx, child: string | undefined, request: string, files: string[]) {
  const student = await viewerContext(db, { id: scope.userId, role: scope.role }, child);
  if (!student) throw new AuthzError();
  assertBranch(scope, student.branchId);
  await assertAiSwitches(db, scope, "assistant", { branchId: student.branchId });
  for (const text of [request, ...files]) {
    const blocked = await protectedQuestion(db, student, text);
    if (blocked) return { student, blocked };
  }
  return { student };
}

/** Chat supplies an explicit tool action. The standalone study form still accepts a plain question. */
export async function studyTurn(ctx: AgentCtx, raw: string, child?: string, chat = false, material = "", actionInput?: z.infer<typeof proposal>): Promise<StudyReply> {
  const { db, scope } = ctx;
  const request = z.string().trim().min(1).max(chat ? 12000 : 700).parse(raw);
  let question = request;
  const student = await viewerContext(db, { id: scope.userId, role: scope.role }, child);
  if (!student) throw new AuthzError();
  const { branchId, studentId } = student;
  assertBranch(scope, branchId);
  await assertAiSwitches(db, scope, "assistant", { branchId });
  const blocked = await protectedQuestion(db, student, question);
  if (blocked) return { text: blocked };
  const parent = scope.role === "parent";
  const today = todayIST();
  let draft: z.infer<typeof proposal>;
  let warning: string | undefined;
  try {
    const model = { ...ctx, branchId, names: new Set([scope.userName, student.name]) };
    // Only the student's own words choose an action. A file may supply a problem to solve.
    if (actionInput) {
      draft = actionInput;
      if (draft.intent === "solve" && material) question = (request + "\n" + material).slice(0, 12000);
    } else if (material && !parent) {
      const choice = await propose(model, task + "\nA file is attached. For requests to explain or solve it, choose solve. Return only the intent.", request, proposal.pick({ intent: true }));
      if (choice.intent === "solve") {
        question = (request + "\n" + material).slice(0, 2000);
        const protectedText = await protectedQuestion(db, student, question);
        if (protectedText) return { text: protectedText };
        draft = await propose(model, task, question, proposal.extend({ intent: z.literal("solve") }));
      } else draft = choice;
    } else {
      const choice = await propose(model, task, request, proposal.extend({ intent: intent.or(z.literal("research")) }));
      if (choice.intent === "research") {
        const { runTurn } = await import("./loop");
        const reply = await runTurn({ ...ctx, child }, request);
        return { text: reply.text, rich: reply.cards.filter(c => c.type === "sources") };
      }
      draft = { ...choice, intent: choice.intent };
    }
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    warning = e.message;
    question = request;
    draft = { intent: "other" };
  }
  const fresh = await viewerContext(db, { id: scope.userId, role: scope.role }, studentId);
  if (!fresh || fresh.studentId !== studentId || fresh.branchId !== branchId) throw new AuthzError();
  const recheck = await protectedQuestion(db, fresh, question);
  if (recheck) return { text: recheck };
  const facts = {
    fees: async () => {
      const f = await feeView(db, fresh, scope.userId, today);
      const date = (day: string) => new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      const next = f.nextDue;
      return 'Balance remaining is ' + formatINR(f.balancePaise) + ' after payments of ' + formatINR(f.paidPaise) + '. Full fee ' + formatINR(f.totalFeePaise) + '.' +
        (next?.overdue ? ' The total overdue is ' + formatINR(f.overduePaise) + ', overdue since ' + date(next.dueOn) + '.' :
          next ? ' The next instalment of ' + formatINR(next.amountPaise) + ' is due on ' + date(next.dueOn) + '.' : '');
    },
    classes: async () => {
      const now = Date.now();
      const rows = (await calendarPreview(db, tx => occurrencesForBatches(tx, fresh.batchIds, today, addDays(today, 6))))
        .filter(x => Date.parse(x.date + "T00:00:00+05:30") + x.endMin * 60000 > now && x.status !== "completed");
      return rows.map(x => `${x.date} · ${formatHm(x.startMin)} · ${x.subject || x.batchName} · ${x.live ? x.room : x.status}`).join("\n") || "No classes scheduled this week.";
    },
    homework: async () => (await familyHomework(db, fresh)).filter(h => !h.done && !h.closed).map(h => `${h.title} · due ${h.dueOn}`).join("\n") || "No homework waiting.",
    attendance: async () => {
      const months = (await studentAttendanceTrend(db, fresh, today, 2)).filter(m => m.percent !== null);
      if (!months.length) return "No attendance recorded yet.";
      const rows = months.some(m => m.absent) ? await attendanceRows({ ...ctx, now: ctx.now ?? new Date() },
        { from: months[0].month + "-01", to: today }, fresh) : [];
      return months.map(m => {
        const dates = [...new Set(rows.filter(r => r.absent && r.date.startsWith(m.month)).map(r => r.date))].sort();
        return `${m.month} attended ${m.classes - m.absent} of ${m.classes}, absent ${m.absent}, ${m.percent}% attendance` +
          (dates.length ? ". Absence dates " + dates.join(", ") : "");
      }).join("\n");
    },
  };
  const action = draft.intent;
  const answer = (text: string) => ({ text, warning });
  if (action === "other" || (parent && ["plan", "practice", "practice_test", "notes", "solve"].includes(action))) return answer(parent ? "Ask about your linked child’s released results, attendance, fees, homework or classes." : help);
  if (action === "solve") {
    let working = solve(question, draft.steps);
    if (working === null) {
      // One more try, then the method in words: the student still learns something and can send it to the teacher.
      const again = await propose({ ...ctx, branchId, names: new Set([scope.userName, student.name]) }, task + "\nThe intent is solve. An earlier draft used a number that was neither in the question nor computed in an earlier calc. Compute every number in its own calc.", question, proposal).catch(() => null);
      if (again?.steps) { draft = again; working = solve(question, again.steps); }
    }
    if (working === null) {
      const method = draft.steps?.map(step => step.why).filter(why => !/\p{N}/u.test(why)).join("\n\n");
      if (!method) return answer("I couldn't check the working. Please write the full question with its values.");
      working = method;
      draft = { intent: "solve", steps: [{ why: method }] };
    }
    if (!draft.steps?.some(step => !step.calc)) return answer(working);
    const text = "AI explanation. Check it with your teacher.\n\n" + working;
    const card = await createPending(db, scope, "ask_teacher", { branchId, studentId, question, text },
      { title: "Ask Gaurav Sir", lines: [{ label: "Doubt", value: question }, { label: "Send to", value: "Gaurav Sir" }] });
    return { text, card };
  }
  // Use the topic chosen by the model. Assignment text comes only from the learner's batches.
  const topic = draft.topic;
  let assigned = "";
  if (!parent && topic && (action === "notes" || action === "homework")) {
    assigned = (await familyHomework(db, fresh, today))
      .filter(h => [h.subject, h.title, h.details].some(field => field.toLowerCase().split(/[^a-z]+/).some(word => word.startsWith(topic))))
      .map(h => "Homework · " + h.title + " · due " + h.dueOn + (h.details ? " — " + h.details : "")).join("\n");
    if (action === "homework") return answer(assigned || "No matching homework found.");
  }
  if (action === "notes") {
    const [own, libraries] = await Promise.all([myNotes(db, fresh), Promise.all(fresh.batchIds.map(id => studentLibrary(db, scope.userId, id)))]);
    const titles = [...own.map(n => n.title), ...libraries.flatMap(l => l?.chapters.flatMap(c => c.items.filter(i => i.type === "notes").map(i => i.title)) ?? [])];
    const notes = titles.slice(0, 20).join("\n") || "No notes found yet.";
    return { ...answer([notes, assigned].filter(Boolean).join("\n\n")), rich: [{ type: "link", title: "Study material", href: "/learn/notes", label: "Open my notes" }] };
  }
  if (action === "fees" || action === "classes" || action === "homework" || action === "attendance") return answer(await facts[action]());
  const homework = (await familyHomework(db, fresh)).filter(h => !h.done && !h.closed);
  const done = (await studentTests(db, fresh)).filter(t => t.state === "results" && t.endsAt <= new Date()).slice(0, 3);
  const results = await Promise.all(done.map(t => studentResult(db, fresh, t.id)));
  const last = results[0];
  const weak = last?.topics.filter(t => t.percent < 100).slice(0, 3) ?? [];
  const focus = weak[0]?.chapter || last?.topics[0]?.chapter || "Percentages";
  if (action === "practice_test") {
    for (const t of done) {
      const { schedule, active } = await practiceHistory(db, fresh, t.id);
      if (active) return { text: "You have practice in progress.", rich: [{ type: "link", title: t.title, href: "/learn/tests/" + t.id, label: "Resume practice" }] };
      if (!schedule.due.length) continue;
      const preview = { title: "Practise missed questions", lines: [{ label: "Test", value: t.title }, { label: "Questions due", value: String(schedule.due.length) }, { label: "Time", value: t.durationMin + " minutes" }] };
      return { text: "Confirm when you are ready to start the timer. This practice does not affect your rank.",
        card: await createPending(db, scope, "start_practice", { branchId, studentId, testId: t.id, due: schedule.due }, preview) };
    }
    return answer("No missed questions are due on your latest released tests. Ask for a practice worksheet instead.");
  }
  if (action === "plan" || action === "practice") {
    const plan = action === "plan";
    const start = draft.start === "tomorrow" ? addDays(today, 1) : today;
    const preview: PreviewLines = plan ? { title: "Revision plan", lines: [
      { label: start, value: `Review ${focus}. Write down the first step you missed.` },
      { label: addDays(start, 1), value: homework[0] ? `Finish ${homework[0].title} (due ${homework[0].dueOn}).` : `Practise ${weak[1]?.chapter || focus} without notes.` },
      { label: addDays(start, 2), value: `Redo ${focus} under a timer. Check each error against your method.` },
    ] } : { title: "Practice set", lines: practice(draft.topic ?? focus) };
    return { text: "Check this before saving it to your study shelf.", card: await createPending(db, scope, "save_study", { branchId, studentId, preview }, preview) };
  }
  const attendance = await facts.attendance();
  const scores = results.flatMap(r => r ? [`${r.test.title} · ${r.score/100}/${r.max/100} · rank ${r.rank} of ${r.participants}`] : []);
  const reply = answer([scores.join("\n") || "No released results yet.", weak.length ? "Review next · " + weak.map(t => `${t.chapter} (${t.percent}%)`).join(", ") : "",
    action === "progress" ? `${attendance}\n${homework.length} homework task${homework.length === 1 ? "" : "s"} waiting.` : ""].filter(Boolean).join("\n\n"));
  if (!chat) return reply;
  const report = await progressCard({ ...ctx, now: ctx.now ?? new Date() }, fresh, { tool: "my_progress", args: { studentId } });
  return { ...reply, rich: [report] };
}

registerTool(defineTool({
  name: "ask_teacher", perm: "study.save", kind: "write",
  description: "Only when the learner asks to send their doubt to Gaurav Sir. Prepare the question and optional explanation for review.",
  schema: z.strictObject({ question: z.string().trim().min(1).max(2000), explanation: z.string().trim().max(4000).optional() }),
  async prepare(ctx, input) {
    const { student, blocked } = await studyGuard(ctx, ctx.child, input.question, []);
    if (ctx.scope.role !== "student") throw new AuthzError();
    if (blocked) throw new UserError(blocked);
    const text = input.explanation ?? "";
    return { kind: "preview", payload: { branchId: student.branchId, studentId: student.studentId, question: input.question, text },
      preview: { title: "Ask Gaurav Sir", lines: [{ label: "Doubt", value: input.question }, ...(text ? [{ label: "Explanation", value: text }] : [])] } };
  },
  execute: askTeacher,
}));

const studyRequest = proposal.omit({ steps: true }).extend({
  topic: z.enum(["auto", "ratio", "speed", "work", "percent"]).optional(),
  intent: z.enum([...intent.exclude(["solve", "other", "practice"]).options, "save_worksheet"] as const),
});
for (const parent of [false, true]) {
  registerTool(defineTool({
    name: parent ? "child_progress" : "study_help",
    perm: parent ? "parent.view" : "study.save", kind: "draft", untrustedText: true,
    description: parent ? "Read the linked child's released progress report, results, fees, attendance, homework or classes."
      : "Read your released results, attendance, fees, homework, notes or classes. Use plan, save_worksheet or practice_test only to prepare an explicitly requested saved activity. For explanations and exercises answer directly.",
    schema: parent ? proposal.pick({ intent: true }).extend({ intent: z.enum(["fees", "results", "attendance", "homework", "classes", "progress"]) })
      : studyRequest,
    async prepare(ctx, input: z.infer<typeof studyRequest>) {
      const reply = await studyTurn(ctx, ctx.userText!, ctx.child, true, "", { ...input,
        topic: input.topic === "auto" ? undefined : input.topic,
        intent: input.intent === "save_worksheet" ? "practice" : input.intent });
      if (reply.card) ctx.emit?.({ type: "card", card: reply.card });
      return { kind: "answer", card: reply.rich?.[0], model: { text: reply.text, preview: reply.card?.preview } };
    },
  }));
}

export async function startStudyPractice({ db, scope, now }: ToolCtx, p: Record<string, unknown>) {
  const student = await viewerContext(db, { id: scope.userId, role: scope.role });
  if (scope.role !== "student" || !student || student.studentId !== p.studentId || student.branchId !== p.branchId) throw new AuthzError();
  assertBranch(scope, student.branchId);
  if (await running(db, student)) throw new UserError(locked);
  const testId = String(p.testId);
  const current = await practiceHistory(db, student, testId, now);
  if (current.active || JSON.stringify(current.schedule.due) !== JSON.stringify(p.due)) throw new UserError("Practice has changed. Ask for a fresh practice test.");
  const id = await startPractice(db, student, testId, now, true);
  return { message: "Practice started.", link: { href: `/learn/tests/${testId}?attempt=${id}`, label: "Open practice" } };
}

export async function askTeacher({ db, scope, actionId }: ToolCtx, p: Record<string, unknown>) {
  const student = await viewerContext(db, { id: scope.userId, role: scope.role });
  if (scope.role !== "student" || !student || student.studentId !== p.studentId || student.branchId !== p.branchId) throw new AuthzError();
  assertBranch(scope, student.branchId);
  const blocked = await protectedQuestion(db, student, String(p.question));
  if (blocked) throw new UserError(blocked);
  await db.insert(agentWork).values({ branchId: student.branchId, userId: scope.userId, kind: "study_doubt", ref: actionId!,
    data: { name: student.name, question: p.question, explanation: p.text } });
  return { message: "Sent to Gaurav Sir." };
}

export async function saveStudy({ db, scope, actionId }: ToolCtx, p: Record<string, unknown>) {
  const student = await viewerContext(db, { id: scope.userId, role: scope.role });
  if (scope.role !== "student" || !student || student.studentId !== p.studentId || student.branchId !== p.branchId) throw new AuthzError();
  assertBranch(scope, student.branchId);
  if (await running(db, student)) throw new UserError(locked);
  await db.insert(agentWork).values({ branchId: student.branchId, userId: scope.userId, kind: "study", ref: actionId!, data: p });
  return { message: "Saved to your study shelf." };
}

export async function shelf(db: DB, scope: Scope, student: StudentContext) {
  if (scope.role !== "student" || await running(db, student)) return [];
  const rows = await db.select().from(agentWork).where(and(eq(agentWork.userId, scope.userId), eq(agentWork.branchId, student.branchId),
    eq(agentWork.kind, "study"))).orderBy(desc(agentWork.createdAt)).limit(20);
  return rows.flatMap(r => {
    const data = r.data as { studentId: string; preview: PreviewLines };
    return data.studentId === student.studentId ? [{ id: r.id, ...data.preview }] : [];
  });
}
