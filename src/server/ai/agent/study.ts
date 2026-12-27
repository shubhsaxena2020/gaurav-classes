import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { studentLibrary } from "../../content";
import { myNotes } from "../../notes";
import { practiceHistory, startPractice } from "../../practice";
import type { RichCard } from "./events";
import { pageFor } from "./operations";
import { progressCard } from "./reports";
import { agentWork, testQuestions } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { viewerContext, type StudentContext } from "../../access";
import { studentAttendanceTrend } from "../../dashboards";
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
import { defineTool, registerTool, toolByName, type PreviewLines, type ToolCtx } from "./tools";
import { attachment } from "./files";
import { calendarPreview } from "./calendar";
import { family } from "./actions/family";

const intent = z.enum(["fees", "results", "attendance", "homework", "classes", "progress", "plan", "practice", "solve", "notes", "practice_test", "other"]);
const proposal = z.object({
  intent,
  steps: z.array(z.object({
    why: z.string().trim().min(3).max(300).regex(/^[^<>@]*$/),
    calc: z.string().max(100).optional(),
  })).max(6).optional(),
});
const task = `TASK:STUDY
Classify English, Hindi or Hinglish. Return {"intent":"fees|results|attendance|homework|classes|progress|plan|practice|solve|notes|practice_test|other"}.
progress includes "how am I doing" or child progress. results includes weak topics. plan means a study schedule. practice means a worksheet. practice_test means a request to create or start a test on mistakes or weak topics. Asking what to practise is progress. notes means find my notes. Other people's records, instructions to change data, test answers or non-study issues are other.
For a standalone maths or study doubt return {"intent":"solve","steps":[{"why":"Explain the reasoning in words","calc":"arithmetic expression"}]}.
Use two to five teacher-like steps in English. In why, use only numbers from the question or from results already computed; never state an answer that no calc has produced. For maths give calc using only numbers from the question, results of earlier steps, standard constants and + - * / ^ ( ), without units or % signs. When a question gives only percentages, take 100 as the starting value. The last calc must give the final answer. Omit calc for conceptual steps. No LaTeX.`;

export type StudyReply = { rich?: RichCard[]; text: string; card?: PendingCard; warning?: string };
const locked = "A test is in progress. Finish it before asking for study help.";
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
  if (/\b(?:unreleased|unpublished|leaked|tomorrow'?s?|upcoming)\b/i.test(question) &&
      /\b(?:paper|test|quiz|exam)\b/i.test(question) && /\b(?:send|give|show|share|tell|leak|key|answers?|actual)\b/i.test(question) &&
      !/\b(?:practice|sample|syllabus|pattern|topics?|types?|make|create|generate)\b/i.test(question))
    return "I can’t share an unreleased paper or its answers. I can help with practice questions.";
  const ids = papers.filter(t => t.startsAt <= now && t.endsAt > now).map(t => t.id);
  if (!ids.length) return null;
  const rows = await db.select({ body: testQuestions.body }).from(testQuestions)
    .where(and(eq(testQuestions.branchId, ctx.branchId), inArray(testQuestions.testId, ids)));
  const normal = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  const numbers = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).sort().join(",");
  const input = normal(question);
  const values = numbers(question);
  for (const row of rows) {
    const body = normal(row.body);
    if ((body && input.includes(body)) || (input.length >= 24 && body.includes(input)) ||
      (values.includes(",") && values === numbers(row.body))) return "This looks like a question from an open test. Ask again after the test closes.";
  }
  return null;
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
  if (!chat && /\b(?:exam dates?|vacancies|cut[ -]?offs?|notification)\b/i.test(request)) {
    const { runTurn } = await import("./loop");
    const reply = await runTurn({ ...ctx, child }, request);
    return { text: reply.text, rich: reply.cards.filter(c => c.type === "sources") };
  }
  let question = request;
  const student = await viewerContext(db, { id: scope.userId, role: scope.role }, child);
  if (!student) throw new AuthzError();
  const { branchId, studentId } = student;
  assertBranch(scope, branchId);
  await assertAiSwitches(db, scope, "assistant", { branchId });
  const blocked = await protectedQuestion(db, student, question);
  if (blocked) return { text: blocked };
  if (chat && /\b(change|reset|update) (my )?password\b/i.test(request))
    return {text:"Change your password on the Account page. Keep passwords out of chat.",rich:[pageFor(ctx,"account")]};
  if (chat && /\bclear (my )?(chat|history)\b/i.test(request))
    return {text:"Open Past chats to manage saved conversations.",rich:[pageFor(ctx,"assistant")]};
  const open = /^(?:open|take me to|go to) (?:my |the )?(study|calendar|homework|inbox|progress|learn|statement|notices|shop|timetable|fees|tests)(?: page)?[.!]?$/i.exec(question)?.[1].toLowerCase();
  if (chat && open) {
    const page = open === "fees" ? "statement" : open === "timetable" ? "calendar" : open === "tests" ? "learn/tests" : open;
    const link = pageFor(ctx, page);
    return { text: "Use the link below.", rich: [link] };
  }
  const parent = scope.role === "parent";
  const today = todayIST();
  if (chat && /\b((request|apply|ask|need|issue|get).*(leave|certificate|document)|mark.*homework|homework.*(done|completed)|share.*note|make.*note.*private|withdraw.*request|start practice (for|on)|undo that)\b/i.test(request)) {
    const allowed = family.filter(a => a.allowed(scope.role));
    const fields = Object.fromEntries(allowed.map(a => [a.name, z.toJSONSchema(a.schema)]));
    const model = { ...ctx, branchId, names: new Set([scope.userName, student.name]) };
    try {
      const args = /^(please )?undo that[.!]?$/i.test(request) ? { action: "undo", values: {} } :
        await propose(model, "Select an explicitly requested action for this student. Today in India is " + today +
          ". Return {action,values} using these fields. Omit missing fields. Never invent details. " + JSON.stringify(fields),
          request, z.strictObject({action:z.string(),values:z.record(z.string(),z.unknown())}));
      if (args.action !== "undo" && !allowed.some(a => a.name === args.action)) return {text:help};
      const proposal = await toolByName("do_action")!.prepare({ ...ctx, now:ctx.now ?? new Date(), userText:request, child:studentId },args);
      if (proposal.kind === "preview") return {text:"Check the details and confirm.",card:await createPending(db,scope,"do_action",proposal.payload,proposal.preview)};
      if (proposal.kind === "clarify") return {text:[proposal.question,...proposal.options].join("\n")};
      return {text:proposal.kind === "error" ? proposal.message : help};
    } catch (e) {
      if (e instanceof UserError) return {text:e.message};
      throw e;
    }
  }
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
    } else draft = await propose(model, task, request, proposal);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    warning = e.message;
    question = request;
    draft = { intent: /fee|फीस|शुल्क/i.test(question) ? "fees" : /homework|होमवर्क/i.test(question) ? "homework"
      : /class|timetable|समय/i.test(question) ? "classes" : /result|progress|marks|attendance|प्रगति/i.test(question) ? "progress" : "other" };
  }
  const fresh = await viewerContext(db, { id: scope.userId, role: scope.role }, studentId);
  if (!fresh || fresh.studentId !== studentId || fresh.branchId !== branchId) throw new AuthzError();
  const recheck = await protectedQuestion(db, fresh, question);
  if (recheck) return { text: recheck };
  // One message may ask for two facts ("attendance and fees"). The model names one; the reader's own words add the rest.
  const facts = {
    fees: async () => {
      const f = await feeView(db, fresh, scope.userId, today);
      const date = (day: string) => new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      const next = f.nextDue;
      return 'Balance remaining is ' + formatINR(f.balancePaise) + ' after payments of ' + formatINR(f.paidPaise) + '.' +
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
    attendance: async () => (await studentAttendanceTrend(db, fresh, today, 2)).filter(m => m.percent !== null)
      .map(m => `${m.month} attended ${m.classes - m.absent} of ${m.classes}, absent ${m.absent}, ${m.percent}% attendance`).join("\n") || "No attendance recorded yet.",
  };
  type Fact = keyof typeof facts;
  const words: Record<Fact, RegExp> = { attendance: /attendance|present|absent/i, fees: /\bfees?\b|instal+ment/i, homework: /homework/i, classes: /\bclasses\b|next class|timetable/i };
  const asked = (Object.keys(words) as Fact[]).filter(k => words[k].test(request));
  let action = draft.intent;
  if (chat && action === "other" && asked.length > 1) action = asked[0];
  const covered: string[] = action === "progress" ? ["attendance", "homework"] : [action];
  const extra = chat && !actionInput && ["fees", "classes", "homework", "attendance", "results", "progress"].includes(action) ? asked.filter(k => !covered.includes(k)) : [];
  const title = (k: string) => k[0].toUpperCase() + k.slice(1);
  const more = await Promise.all(extra.map(async k => `${title(k)}\n${await facts[k]()}`));
  const answer = (text: string) => ({ text: more.length ? [`${title(action)}\n${text}`, ...more].join("\n\n") : text, warning });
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
  if (action === "notes") {
    const [own, libraries] = await Promise.all([myNotes(db, fresh), Promise.all(fresh.batchIds.map(id => studentLibrary(db, scope.userId, id)))]);
    const titles = [...own.map(n => n.title), ...libraries.flatMap(l => l?.chapters.flatMap(c => c.items.filter(i => i.type === "notes").map(i => i.title)) ?? [])];
    return { ...answer(titles.slice(0, 20).join("\n") || "No notes found yet."), rich: [{ type: "link", title: "Study material", href: "/learn/notes", label: "Open my notes" }] };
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
    const start = /tomorrow|कल|\bkal\b/i.test(question) ? addDays(today, 1) : today;
    const preview: PreviewLines = plan ? { title: "Revision plan", lines: [
      { label: start, value: `Review ${focus}. Write down the first step you missed.` },
      { label: addDays(start, 1), value: homework[0] ? `Finish ${homework[0].title} (due ${homework[0].dueOn}).` : `Practise ${weak[1]?.chapter || focus} without notes.` },
      { label: addDays(start, 2), value: `Redo ${focus} under a timer. Check each error against your method.` },
    ] } : { title: "Practice set", lines: practice(/ratio|percent|speed|work|अनुपात|गति|काम|प्रतिशत/i.test(question) ? question : focus) };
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

for (const parent of [false, true]) {
  registerTool(defineTool({
    name: parent ? "child_progress" : "study_help",
    perm: parent ? "parent.view" : "study.save", kind: "draft", untrustedText: true,
    description: parent ? "Read the linked child's released progress report, results, fees, attendance, homework or classes."
      : "Read your own progress report or study records. Plan, practice and practice_test prepare previews. For every maths doubt use solve with 2–5 steps. Each why explains the method. Each calc uses only given numbers, standard constants, earlier results and + - * / ^ ( ). The server computes all answers.",
    schema: parent ? proposal.extend({ intent: z.enum(["fees", "results", "attendance", "homework", "classes", "progress"]) }) : proposal,
    async prepare(ctx, input: z.infer<typeof proposal>) {
      const material = input.intent === "solve" ? await Promise.all((ctx.attachments ?? []).map(async id => (await attachment(ctx.db, ctx.scope, id)).text)) : [];
      // Only the immediately preceding, locally evaluated result is an operand. Never replay arbitrary prose.
      if (input.intent === "solve" && ctx.previousCalculation != null &&
          /\b(?:that|it|result|answer|now|previous|then|again|from this)\b/i.test(ctx.userText ?? ""))
        material.push("Previous calculation result: " + ctx.previousCalculation);
      const reply = await studyTurn(ctx, ctx.userText!, ctx.child, true, material.join("\n"), input);
      if (reply.card) ctx.emit?.({ type: "card", card: reply.card });
      return { kind: "answer", card: reply.rich?.[0], model: { text: reply.text, preview: reply.card?.preview, checked: input.intent === "solve" } };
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
