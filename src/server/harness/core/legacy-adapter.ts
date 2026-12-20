/**
 * Adapter exposing today's assistant tools (src/server/ai/agent/tools.ts) as HarnessTools without editing that file.
 * Read tools: input = legacy schema, run = legacy `prepare` (an `answer`/`clarify`/`error` result).
 * Write tools: `prepare` is the legacy prepare (identical output), `run` = legacy `execute(payload)`.
 * Every legacy tool must be classified below; an unclassified tool throws so nothing ships with a guessed capability.
 */
import { z } from "zod";
import "@/server/ai/testgen/tool"; // registers generate_test, as agent/loop.ts does
import { allTools, type ToolCtx, type ToolDefn } from "@/server/ai/agent/tools";
import type { Capability, DataClass } from "./ids";
import type { AnyHarnessTool, Prepared, ToolContext } from "./tool";
import { labelled } from "./tool";

type Class = { capability: Capability; reads: DataClass[]; emits: DataClass; taint: boolean; cost: { modelCalls?: number; webCalls?: number; estSeconds: number }; note: string };
const own = (reads: DataClass[], emits: DataClass, taint: boolean, note: string, estSeconds = 0.3): Class => ({ capability: "read_own", reads, emits, taint, cost: { estSeconds }, note });

/**
 * Honest classification of the 14 tools as they behave TODAY. Student names are emitted as D3 by the legacy tools;
 * the old loop pseudonymises them on the way out (agent/pseudonym.ts, r9 H1 in progress). `emits` below is the class
 * AFTER that outbound step (D2) and is only true once WP-06a's serializer is the single path to the model.
 */
export const LEGACY_CLASSES: Record<string, Class> = {
  ask_user: { capability: "compute", reads: [], emits: "D0", taint: false, cost: { estSeconds: 0 }, note: "pause for the user, no data" },
  list_batches: own(["D1"], "D1", false, "batch names are staff-authored (semi); not tainting today, revisit if batches get free text"),
  find_students: own(["D3"], "D2", true, "student names and last 4 digits of phone (D3 before tokenising)"),
  fee_dues: own(["D1", "D3"], "D2", false, "aggregates, or one named student's fees"),
  top_dues: own(["D3"], "D2", true, "student names with dues"),
  attendance_status: own(["D3"], "D2", true, "student names; r2 M1 found this bypassed the old per-turn taint, so it is tainting here"),
  list_tests: own(["D1"], "D1", true, "test titles are staff text"),
  list_paper_sources: own(["D1"], "D1", true, "paper titles come from uploads"),
  add_student: { capability: "write_domain", reads: ["D3"], emits: "D2", taint: true, cost: { estSeconds: 0.5 }, note: "creates a student and optional enrolment" },
  record_fee: { capability: "write_money", reads: ["D3"], emits: "D2", taint: true, cost: { estSeconds: 0.5 }, note: "records a payment" },
  mark_attendance: { capability: "write_domain", reads: ["D3"], emits: "D2", taint: true, cost: { estSeconds: 0.5 }, note: "writes an attendance sheet" },
  post_notice: { capability: "write_domain", reads: ["D1"], emits: "D1", taint: true, cost: { estSeconds: 0.4 }, note: "publishes a notice to students, parents and teachers; it is an outbound disclosure, preview must show the audience" },
  publish_test: { capability: "write_domain", reads: ["D1"], emits: "D1", taint: true, cost: { estSeconds: 0.4 }, note: "makes a test visible to students" },
  generate_test: { capability: "write_domain", reads: ["D1", "D3"], emits: "D1", taint: true, cost: { modelCalls: 40, webCalls: 3, estSeconds: 90 }, note: "creates a DRAFT test; may also query the web when useWeb is set (egress-like, WP-04/07 re-classify)" },
};

/** Output of a read tool: the legacy prepare result. The model-visible part is `unknown` in the legacy API, hence `legacy: true`. */
const CardOut = z.object({ type: z.literal("result"), title: z.string().max(200), text: z.string().max(2000).optional(), columns: z.array(z.string().max(80)).max(20).optional(), rows: z.array(z.array(z.string().max(500)).max(20)).max(200).optional() });
const ReadOut = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer"), model: labelled(z.unknown(), "semi"), card: CardOut.optional() }),
  z.object({ kind: z.literal("clarify"), question: z.string().max(500), options: z.array(z.string().max(200)).max(20) }),
  z.object({ kind: z.literal("error"), message: z.string().max(500) }),
]);
const ExecOut = z.object({ message: z.string().max(1000), link: z.object({ href: z.string().max(300), label: z.string().max(120) }).optional(), kick: z.boolean().optional() });

const toLegacyCtx = (c: ToolContext): ToolCtx => ({ db: c.db, scope: c.scope, ip: c.ip, now: c.now, userText: c.userText, actionId: c.actionId, tainted: c.ledger.sawUntrusted || c.ledger.influenced });

export function adaptLegacyTool(t: ToolDefn): AnyHarnessTool {
  const c = LEGACY_CLASSES[t.name];
  if (!c) throw new Error(`legacy tool "${t.name}" has no harness classification (add it to LEGACY_CLASSES)`);
  const write = c.capability === "write_domain" || c.capability === "write_money";
  if ((t.kind === "write") !== write) throw new Error(`legacy tool "${t.name}" kind/capability mismatch`);
  const base = {
    name: t.name,
    description: t.description,
    version: 1,
    perm: t.perm,
    input: t.schema,
    capability: c.capability,
    data: { reads: c.reads, emits: c.emits },
    taint: { produces: c.taint, requiresClean: write ? true : undefined },
    cost: c.cost,
    concurrency: write ? ("serial" as const) : ("parallel_safe" as const),
    idempotent: !write,
    legacy: true,
  };
  if (write) {
    return {
      ...base,
      output: ExecOut,
      prepare: (ctx, input) => t.prepare(toLegacyCtx(ctx), input) as Promise<Prepared>,
      run: (ctx, payload) => {
        if (!t.execute) throw new Error(`legacy tool "${t.name}" has no execute`);
        return t.execute(toLegacyCtx(ctx), payload as Record<string, unknown>);
      },
    } as AnyHarnessTool;
  }
  return { ...base, output: ReadOut, run: (ctx, input) => t.prepare(toLegacyCtx(ctx), input) as Promise<z.infer<typeof ReadOut>> } as AnyHarnessTool;
}

/** All tools the legacy assistant can offer right now, including ones registered by side-effect imports (generate_test). */
export const legacyTools = (): AnyHarnessTool[] => allTools().map(adaptLegacyTool);
