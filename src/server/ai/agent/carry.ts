// Keeps a long order's job up to date while a turn works on it, and decides at the end whether it carries on.
import type { DB } from "@/db";
import { authRevision } from "./lifecycle";
import { beatJob, MAX_ACTIVE_MS, MAX_CONTINUATIONS, saveJob, view, type JobState } from "./job";
import { checkCounts, shortPapers } from "./paper-work";
import { unsettled } from "./parts";
import type { ToolCtx } from "./tools";
import type { TurnCard } from "./loop";
import type { AgentEvent } from "./events";
import type { Ticket } from "./turn-state";

type Start = Pick<JobState, "thread" | "child" | "text" | "attachments" | "branches" | "replyId">;

const score = (s: JobState) => s.parts.filter(p => p.done).length + s.papers.reduce((n, p) => n + p.have, 0) +
  Object.keys(s.ledger).length + s.previews.length;

export function carry(opts: { db: DB; userId: string; branchId: string; id?: string; start: Start; resume?: JobState;
  toolCtx: ToolCtx & { previews: Set<string>; sources: Set<string> }; cards: TurnCard[]; ticket: Ticket; emit: (e: AgentEvent) => void; saved: () => JobState["saved"] }) {
  const { db, userId, id, resume, toolCtx, cards, ticket, emit } = opts;
  const began = Date.now();
  const state: JobState = resume ? structuredClone(resume) : { ...opts.start, revision: "", status: "running", lease: opts.start.replyId, beat: began,
    runs: 0, activeMs: 0, failures: 0, auto: true, parts: [], papers: [], cards: [], ledger: {}, previews: [], saved: [], tainted: false, sources: [], note: "" };
  const spent = state.activeMs, before = score(state);
  let stored = !!resume;

  const open = () => {
    checkCounts(toolCtx.parts, toolCtx.papers, cards);
    return unsettled(toolCtx.parts).length > 0 || shortPapers(toolCtx.papers).length > 0;
  };
  /** Whether a later request may take over what is not finished in this one. */
  const room = () => !!id && state.runs < MAX_CONTINUATIONS && spent + Date.now() - began < MAX_ACTIVE_MS - 30_000;

  function snapshot() {
    Object.assign(state, { parts: toolCtx.parts ?? state.parts, papers: toolCtx.papers ?? state.papers, cards: [...cards],
      previews: [...toolCtx.previews], sources: [...toolCtx.sources], tainted: !!toolCtx.tainted, saved: opts.saved(), activeMs: spent + Date.now() - began });
  }
  async function write(database: DB) {
    if (!id) return;
    state.revision ||= await authRevision(database, userId);
    await saveJob(database, userId, opts.branchId, id, state);
    stored = true;
  }
  const own = () => { ticket.job ??= (database, renew) => beatJob(database, userId, id!, state.lease, renew); };
  if (resume) own();
  const needed = () => !!id && (stored || !!toolCtx.parts || !!toolCtx.papers?.length);

  return {
    state, open, room,
    async checkpoint() {
      if (!needed()) return;
      checkCounts(toolCtx.parts, toolCtx.papers, cards);
      snapshot();
      await write(db);
      own();
      emit({ type: "job", job: view(id!, state) });
    },
    /** `cut` is a turn that stopped for lack of time or of an answer, not because the work is settled. */
    decide(cut: boolean, offline: boolean, halted: boolean) {
      const pending = open() && !halted;
      snapshot();
      state.failures = score(state) > before ? 0 : state.failures + 1;
      state.status = !pending ? "done" : !(cut || offline || shortPapers(toolCtx.papers).length) ? "done" : room() ? "waiting" : "limit";
      // A service that fails twice in a row, or a turn that adds nothing three times, waits for the person.
      state.auto = state.status === "waiting" && state.failures < (offline ? 2 : 3);
      return state.status;
    },
    /** Saves the result with the reply, in the reply's transaction. Returns what the screen shows. */
    async finish(tx: DB) {
      if (!needed()) return;
      state.cards = [...cards];
      await write(tx);
      return view(id!, state);
    },
  };
}
