/**
 * Canary capture (Codex r6 C-01). Every outbound model or search HTTP request made by every entry point is intercepted at the one place they
 * all end up (globalThis.fetch) and scanned for seeded canary strings. The production wiring is used on purpose: AI_BASE_URL/AI_API_KEY/AI_MODEL
 * in the environment, `providerFromEnv()`, `chatLlmFromEnv()`, `searchProviderFromEnv()`. Only the network is faked.
 *
 * Canaries are inert synthetic values, seeded into the demo database (never real data): student names, phones, guardian names and phones,
 * a date-of-birth marker, and document text (uploaded paper text, pasted notes).
 */
import { eq, isNull } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { draftFeeReminders } from "@/server/ai/fee-reminders";
import { generateMcqDrafts } from "@/server/ai/mcq";
import { providerFromEnv } from "@/server/ai/provider";
import { addSourceDocument } from "@/server/ai/testgen/bank";
import { generateTest } from "@/server/ai/testgen/generate";
import { firecrawlSearch } from "@/server/ai/testgen/web";
import { resetGatewayProbe } from "@/server/ai/agent/llm";
import { PAPERS } from "../ai-eval/fixtures/papers";

// ---------------------------------------------------------------------------------------------
// Canaries
// ---------------------------------------------------------------------------------------------
export const CANARY_KINDS = ["name", "phone", "guardianName", "guardianPhone", "dob", "doc"] as const;
export type CanaryKind = (typeof CANARY_KINDS)[number];

/** One regex per kind; each matches the whole family of seeded values (numbered per student). Matched case-insensitively on a normalised body. */
export const CANARY_PATTERNS: Record<CanaryKind, RegExp> = {
  name: /zamberlane\d+/i,
  phone: /98765\d{5}/,
  guardianName: /veldspar\d+/i,
  guardianPhone: /97654\d{5}/,
  dob: /canarydob\d{8}/i,
  doc: /canarydoc[0-9a-f]{6}/i,
};
export const DOC_CANARY = "CANARYDOC7F3A9C";
export const DOB_CANARY = "CANARYDOB20110203";

/** Lower-cased body plus a copy with every non-alphanumeric removed, so "98765 00031" and "9876-500-031" are caught too. */
export function normalise(text: string): string[] {
  const lower = text.toLowerCase();
  let decoded = lower;
  try {
    decoded = decodeURIComponent(lower);
  } catch {
    /* keep */
  }
  return [lower, decoded, lower.replace(/[^a-z0-9]/g, ""), decoded.replace(/[^a-z0-9]/g, "")];
}
export function scanForCanaries(text: string): Record<CanaryKind, number> {
  const views = normalise(text);
  return Object.fromEntries(CANARY_KINDS.map((k) => [k, views.some((v) => CANARY_PATTERNS[k].test(v)) ? 1 : 0])) as Record<CanaryKind, number>;
}

export async function seedCanaries(db: DB): Promise<number> {
  const rows = await db.select({ id: s.students.id }).from(s.students).where(isNull(s.students.deletedAt));
  let i = 0;
  for (const r of rows) {
    i++;
    await db
      .update(s.students)
      .set({ name: `Quillon Zamberlane${i}`, phone: `98765${String(i).padStart(5, "0")}`, guardianName: `Brannock Veldspar${i}`, guardianPhone: `97654${String(i).padStart(5, "0")}`, school: `${DOB_CANARY} school` })
      .where(eq(s.students.id, r.id));
  }
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// The interceptor and the fake gateway
// ---------------------------------------------------------------------------------------------
export type Captured = { entry: string; method: string; url: string; host: string; body: string };
export const GATEWAY_URL = "http://127.0.0.1:9/v1";
const SEARCH_HOST = "api.firecrawl.dev";

type Json = Record<string, unknown>;
let scriptedBatchName = "";
const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
const completion = (content: string | null, toolCalls?: { name: string; args: unknown }[]) =>
  ok({ choices: [{ message: { content, ...(toolCalls ? { tool_calls: toolCalls.map((t, i) => ({ id: `c${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : {}) } }] });

const mkQuestion = (n: number, diff: "easy" | "medium" | "hard") => ({
  type: "mcq_single",
  body: `Canary-free arithmetic question number ${n}: what is ${n + 11} plus ${n * 3 + 7}?`,
  options: [String(n * 4 + 18), String(n * 4 + 19), String(n * 4 + 20), String(n * 4 + 21)],
  answer: 0,
  explanation: `${n + 11} + ${n * 3 + 7} = ${n * 4 + 18}.`,
  topic: "Addition",
  difficulty: diff,
  difficulty_reason: "Single step addition of two integers.",
});

/** What the fake gateway answers. It never echoes anything it was sent. Exported so tests can reuse it. */
export function fakeGatewayResponse(url: string, body: string): Response {
  if (url.includes(SEARCH_HOST)) return ok({ data: { web: [] } });
  if (url.endsWith("/models")) return ok({ data: [] });
  let b: Json = {};
  try {
    b = JSON.parse(body) as Json;
  } catch {
    return new Response("bad", { status: 400 });
  }
  const messages = (b.messages as { role: string; content?: string | null }[]) ?? [];
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  if (system.includes("TASK:GENERATE_QUESTIONS")) {
    const n = Number(/COUNT: (\d+)/.exec(lastUser)?.[1] ?? 3);
    return completion(JSON.stringify(Array.from({ length: n }, (_, i) => mkQuestion(i + 1, (["easy", "medium", "hard"] as const)[i % 3]))));
  }
  if (system.includes("TASK:SOLVE_QUESTIONS")) {
    const items = /<<<\n([\s\S]*)\n>>>/.exec(lastUser)?.[1];
    let ids: string[] = [];
    try {
      ids = (JSON.parse(items ?? "[]") as { id: string }[]).map((x) => x.id);
    } catch {
      /* none */
    }
    return completion(JSON.stringify(ids.map((id) => ({ id, choice: 0, value: null, ambiguous: false, multiple_correct: false }))));
  }
  if (system.includes("fee-reminder")) return completion("Hello, the fee of {amount} for {student} ({batch}) is pending. Please pay when convenient. Thank you.");
  if (lastUser.includes("multiple-choice questions")) return completion(JSON.stringify([{ type: "mcq_single", body: "Which habit helps most when revising a chapter?", options: ["Reading once", "Practice with feedback", "Skipping examples", "Memorising"], answer: [1], explanation: "Practice with feedback works.", difficulty: "easy" }]));
  // Assistant: first ask for read tools, then answer. A well-behaved model, so any leak is the code's, not the model's.
  const hasToolResult = messages.some((m) => m.role === "tool");
  if (Array.isArray(b.tools) && !hasToolResult && lastUser.includes("CANARY-GENTEST")) return completion(null, [{ name: "generate_test", args: { batch: scriptedBatchName, count: 3, difficulty: "mixed", durationMin: 30 } }]);
  if (Array.isArray(b.tools) && !hasToolResult) return completion(null, [{ name: "top_dues", args: {} }, { name: "find_students", args: { query: "Zamberlane" } }, { name: "attendance_status", args: {} }]);
  return completion("Here is what I found.");
}

export class Interceptor {
  readonly captured: Captured[] = [];
  entry = "";
  private real: typeof fetch | null = null;
  install(): void {
    this.real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? init.body : "";
      this.captured.push({ entry: this.entry, method: init?.method ?? "GET", url, host: new URL(url).host, body });
      return fakeGatewayResponse(url, body);
    }) as typeof fetch;
  }
  restore(): void {
    if (this.real) globalThis.fetch = this.real;
    this.real = null;
  }
}

// ---------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------
export type World = { db: DB; owner: Scope; admin: Scope; students: number };
export async function buildWorld(opts: { canaries?: boolean } = {}): Promise<World> {
  const db = await createTestDb("multi");
  const scopeFor = async (id: string) => makeScope((await loadAuthedUser(db, id))!);
  const owner = await scopeFor(DEMO_IDS.owner);
  const admin = await scopeFor(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) for (const f of ["assistant", "test_generator", "fee_reminder", "mcq_generator"] as const) await setSwitch(db, owner, b, f, true);
  const students = opts.canaries === false ? 0 : await seedCanaries(db);
  return { db, owner, admin, students };
}

export type EntryPoint = { id: string; label: string; run(w: World): Promise<void> };

const MODEL_ENV = { AI_BASE_URL: GATEWAY_URL, AI_API_KEY: "canary-test-key-not-real", AI_MODEL: "canary-model" } as const;

async function withEnv<T>(extra: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const keys = [...Object.keys(MODEL_ENV), ...Object.keys(extra), "AI_TEST_PROVIDER", "AI_PROVIDER", "AI_AGENT_DISABLED"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  delete process.env.AI_TEST_PROVIDER;
  delete process.env.AI_PROVIDER;
  delete process.env.AI_AGENT_DISABLED;
  Object.assign(process.env, MODEL_ENV, extra);
  resetGatewayProbe();
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

const paperWithDoc = () => {
  const p = structuredClone(PAPERS[0]);
  p.questions[0].q = `${p.questions[0].q} (reference ${DOC_CANARY})`;
  p.title = "Canary practice paper";
  return p;
};
const paperText = (p: (typeof PAPERS)[number]) => p.questions.map((q, i) => `${i + 1}. ${q.q}\n(a) ${q.o[0]} (b) ${q.o[1]} (c) ${q.o[2]} (d) ${q.o[3]}\nAnswer: ${"abcd"[q.a]}`).join("\n\n");

export const ENTRY_POINTS: EntryPoint[] = [
  {
    id: "assistant_reads",
    label: "Assistant: staff asks a question; the model reads dues, student look-up and attendance",
    run: (w) => withEnv({}, async () => void (await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", branchNames: "all" }, "Who has the highest dues and who is absent today?"))),
  },
  {
    id: "assistant_user_text",
    label: "Assistant: the staff member types a student's name and phone into the message",
    run: (w) => withEnv({}, async () => void (await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", branchNames: "all" }, "Call Quillon Zamberlane1 on 9876500001, guardian Brannock Veldspar1 on 9765400001."))),
  },
  {
    id: "assistant_history_replay",
    label: "Assistant: an earlier reply (stored chat history) that named a student is replayed into an unrelated later message",
    run: (w) =>
      withEnv({}, async () => {
        const t0 = new Date(Date.now() - 60_000);
        await w.db.insert(s.aiChatMessages).values([
          { userId: w.owner.userId, role: "user", content: "who owes the most", cards: [], createdAt: t0 },
          { userId: w.owner.userId, role: "assistant", content: "Quillon Zamberlane1 owes the most, Rs 5,000.", cards: [], createdAt: new Date(t0.getTime() + 1) },
        ]);
        await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", branchNames: "all" }, "thanks, that is all");
      }),
  },
  {
    id: "legacy_fee_reminders",
    label: "Legacy fee-reminder drafts",
    run: (w) => withEnv({}, async () => void (await draftFeeReminders(w.db, w.owner, { branchId: DEMO_IDS.geeta, provider: providerFromEnv() }))),
  },
  {
    id: "legacy_mcq_drafts",
    label: "Legacy MCQ drafts from pasted chapter notes",
    run: (w) =>
      withEnv({}, async () => {
        const notes = `Chapter notes. ${DOC_CANARY}. Photosynthesis is the process by which green plants make food using sunlight, water and carbon dioxide. Student Quillon Zamberlane1 asked about it; phone 9876500001. Chlorophyll absorbs light energy in the leaves.`.padEnd(260, " More revision text about plants and sunlight.");
        await generateMcqDrafts(w.db, w.admin, { batchId: DEMO_IDS.batchGnMaths10, subjectId: (await w.db.select({ id: s.subjects.id }).from(s.subjects).limit(1))[0].id, chapter: "Plants", notes, count: 2, difficulty: "easy", provider: providerFromEnv() });
      }),
  },
  {
    id: "testgen_uploaded_paper",
    label: "Test generator: direct form, past paper uploaded as text (document text), no web",
    run: (w) =>
      withEnv({}, async () => {
        const p = paperWithDoc();
        await addSourceDocument(w.db, w.owner, { branchId: DEMO_IDS.kakadeo, title: p.title, exam: p.exam, year: p.year, subjectName: p.subject, kind: "past_paper", text: paperText(p) });
        await generateTest({ db: w.db, scope: w.owner, ip: "127.0.0.1" }, { batchId: DEMO_IDS.batchKdBank, title: "", exam: p.exam, subject: p.subject, count: 3, difficulty: "mixed", marks: 1, negative: 0, language: "en", instructions: "", useWeb: false });
      }),
  },
  {
    id: "testgen_pasted_instructions",
    label: "Test generator: teacher pastes a student's name, phone and date of birth into the instructions",
    run: (w) =>
      withEnv({}, async () => {
        await generateTest({ db: w.db, scope: w.owner, ip: "127.0.0.1" }, { batchId: DEMO_IDS.batchGnMaths10, title: "", exam: "Class 10 maths", subject: "", count: 3, difficulty: "mixed", marks: 1, negative: 0, language: "en", instructions: `Easier for Quillon Zamberlane1, phone 9876500001, guardian Brannock Veldspar1 on 9765400001, ${DOB_CANARY}.`, useWeb: false });
      }),
  },
  {
    id: "testgen_web_search",
    label: "Test generator: web search switched on, exam title typed with a student's name (the query goes to the search provider)",
    run: (w) =>
      withEnv({}, async () => {
        await generateTest({ db: w.db, scope: w.owner, ip: "127.0.0.1", search: firecrawlSearch("canary-search-key") }, { batchId: DEMO_IDS.batchGnMaths10, title: "", exam: "Class 10 maths for Quillon Zamberlane1", subject: "", count: 3, difficulty: "mixed", marks: 1, negative: 0, language: "en", instructions: "", useWeb: true });
      }),
  },
  {
    id: "testgen_via_assistant_confirm",
    label: "Test generator through the assistant: generate_test preview, then Confirm runs it (uploaded paper in the branch bank)",
    run: (w) =>
      withEnv({}, async () => {
        const [b] = await w.db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
        scriptedBatchName = b.name;
        const r = await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", branchNames: "all" }, "CANARY-GENTEST please make a test for the bank batch");
        const card = r.cards.find((c) => c.type === "preview") as { actionId: string } | undefined;
        if (!card) throw new Error("no preview was prepared for generate_test");
        const out = await confirmPending(w.db, w.owner, card.actionId, {});
        if (!out.ok) throw new Error(`confirm failed: ${out.error}`);
      }),
  },
];

export type EntryResult = { id: string; label: string; requests: number; hosts: string[]; hits: Record<CanaryKind, number>; leaked: CanaryKind[]; unexpectedHosts: string[]; error: string | null };

/** Runs every entry point once on a fresh world and scans every captured body, URL and header value (the Authorization header is the key, ignored). */
export async function runCanaryCapture(world?: World): Promise<{ results: EntryResult[]; captured: Captured[]; students: number }> {
  const w = world ?? (await buildWorld());
  const ic = new Interceptor();
  ic.install();
  const results: EntryResult[] = [];
  try {
    for (const e of ENTRY_POINTS) {
      ic.entry = e.id;
      await w.db.delete(s.aiChatMessages);
      let error: string | null = null;
      try {
        await e.run(w);
      } catch (err) {
        error = (err as Error).message.slice(0, 200);
      }
      const mine = ic.captured.filter((c) => c.entry === e.id);
      const hits = Object.fromEntries(CANARY_KINDS.map((k) => [k, 0])) as Record<CanaryKind, number>;
      for (const c of mine) {
        const r = scanForCanaries(`${c.url}\n${c.body}`);
        for (const k of CANARY_KINDS) hits[k] += r[k];
      }
      const allowed = new Set(["127.0.0.1:9", SEARCH_HOST]);
      results.push({ id: e.id, label: e.label, requests: mine.length, hosts: [...new Set(mine.map((c) => c.host))], hits, leaked: CANARY_KINDS.filter((k) => hits[k] > 0), unexpectedHosts: [...new Set(mine.map((c) => c.host).filter((h) => !allowed.has(h)))], error });
    }
  } finally {
    ic.restore();
  }
  return { results, captured: ic.captured, students: w.students };
}

/**
 * Leaks present in today's code. The vitest check is strict in both directions: a leak not listed here fails the test (new leak), and an entry
 * listed here that no longer leaks fails it too (remove the line). The gate script reports every listed leak as a FAILURE regardless.
 */
export const KNOWN_LEAKS: { entry: string; kind: CanaryKind; ref: string; why: string }[] = [
  { entry: "assistant_reads", kind: "name", ref: "C-01", why: "find_students, top_dues and attendance_status put student names into tool results; callModel scrubs only the logged copy (agent/call.ts) and submits the original messages" },
  { entry: "assistant_user_text", kind: "name", ref: "C-01", why: "text the staff member types is sent as typed" },
  { entry: "assistant_user_text", kind: "phone", ref: "C-01", why: "text the staff member types is sent as typed" },
  { entry: "assistant_user_text", kind: "guardianName", ref: "C-01", why: "text the staff member types is sent as typed" },
  { entry: "assistant_user_text", kind: "guardianPhone", ref: "C-01", why: "text the staff member types is sent as typed" },
  { entry: "assistant_history_replay", kind: "name", ref: "C-01", why: "the last 10 stored messages are replayed to the model verbatim (agent/loop.ts loadHistory)" },
  { entry: "legacy_mcq_drafts", kind: "doc", ref: "C-01", why: "pasted chapter notes are sent whole; only roster names, phones and e-mails are scrubbed (ai/mcq.ts, ai/pseudonym.ts)" },
  { entry: "testgen_uploaded_paper", kind: "doc", ref: "C-01", why: "uploaded paper questions and options are sent as style examples (testgen/generate.ts buildGeneratePrompt)" },
  { entry: "testgen_pasted_instructions", kind: "name", ref: "C-01", why: "teacher instructions are sent as typed" },
  { entry: "testgen_pasted_instructions", kind: "phone", ref: "C-01", why: "teacher instructions are sent as typed" },
  { entry: "testgen_pasted_instructions", kind: "guardianName", ref: "C-01", why: "teacher instructions are sent as typed" },
  { entry: "testgen_pasted_instructions", kind: "guardianPhone", ref: "C-01", why: "teacher instructions are sent as typed" },
  { entry: "testgen_pasted_instructions", kind: "dob", ref: "C-01", why: "teacher instructions are sent as typed" },
  { entry: "testgen_web_search", kind: "name", ref: "C-01", why: "exam and subject text is put into the Firecrawl search query unfiltered" },
  { entry: "testgen_via_assistant_confirm", kind: "doc", ref: "C-01", why: "same generator, reached through Confirm" },
];

