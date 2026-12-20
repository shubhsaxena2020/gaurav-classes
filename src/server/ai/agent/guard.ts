/**
 * WP-06b: the security/policy layer of the legacy assistant turn, built on the harness contract (src/server/harness/core).
 *
 * It replaces the old per-turn boolean `tainted` by the contract's cumulative effect ledger and lineage, and decides every admission with the same
 * pure policy function the harness registry uses (`offerBlock`). Behaviour for users is deliberately unchanged: a turn that read text written by other
 * people still cannot prepare a write (plan A.2: the field-level provenance EXCEPTION was withdrawn; provenance here is evidence and badges, never
 * authorisation). Nothing in this file reads the database, the environment or the network.
 */
import { createHash, randomUUID } from "node:crypto";
import { adaptLegacyTool, LEGACY_CLASSES } from "@/server/harness/core/legacy-adapter";
import { authorizePerm, CLEAN, emptyLedger, mergeLineage, recordEffect, type EffectLedger, type Lineage } from "@/server/harness/core/contract";
import type { DataClass } from "@/server/harness/core/ids";
import type { AnyHarnessTool } from "@/server/harness/core/tool";
import { offerBlock, offerStateFromLedger, type DropReason } from "@/server/harness/core/registry";
import type { Boundary } from "../boundary";
import type { ToolDefn } from "./tools";
import type { ToolCall } from "./llm";

export type FieldSource = "you" | "records" | "derived";
/** What a preview shows about where its values came from. DATA ONLY: field names and sources, never values. */
export type Provenance = { label: Lineage["label"]; data: DataClass; badges: string[]; fields: Record<string, FieldSource>; from: string[] };
export type Admission = DropReason | "unclassified";

const BADGE: Record<FieldSource, string> = { you: "Typed by you", records: "Taken from your records", derived: "Matched or worked out by the assistant" };

const cache = new Map<string, AnyHarnessTool | null>();
/** The contract classification of a legacy tool, or null when it has none (the caller must then fail closed). */
export function classOf(t: ToolDefn): AnyHarnessTool | null {
  const key = `${t.name}:${t.kind}:${t.perm}`;
  if (!cache.has(key)) {
    try {
      cache.set(key, adaptLegacyTool(t));
    } catch {
      cache.set(key, null);
    }
  }
  return cache.get(key) ?? null;
}

/**
 * Does reading with this tool taint the turn? Union of the tool's own flag and the contract classification, so neither source can silently relax the
 * other (a tool author who mislabels one of them still taints). An unclassified read taints.
 */
export function taints(t: ToolDefn): boolean {
  if (t.kind !== "read") return false;
  const c = classOf(t);
  return !!t.untrustedText || !c || c.taint.produces;
}

export class TurnGuard {
  /** The "run" of the legacy assistant: one user message. A card prepared in it is bound to this id. */
  readonly turn = `turn_${randomUUID()}`;
  private ledger: EffectLedger = emptyLedger();
  private lineage: Lineage = CLEAN;
  private readonly reads: { text: string; lineage: Lineage }[] = [];

  constructor(private readonly role: string, private readonly userText: string, private readonly boundary: Boundary) {}

  /** True once the turn read text other people wrote (directly or because a result quoted a roster name). Cumulative; never resets. */
  get tainted(): boolean {
    return this.ledger.sawUntrusted || this.ledger.influenced;
  }
  get effects(): EffectLedger {
    return this.ledger;
  }
  get lineageNow(): Lineage {
    return this.lineage;
  }

  private note(capability: "read_own" | "read_untrusted", l: Lineage) {
    this.ledger = recordEffect(this.ledger, capability, l);
    this.lineage = mergeLineage(this.lineage, l);
  }

  /** Called with a whole step's calls BEFORE any of them runs, so [write, read] is blocked exactly like [read, write]. */
  admitStep(calls: ToolCall[], tools: ToolDefn[]) {
    for (const c of calls) {
      const t = tools.find((x) => x.name === c.function.name);
      if (t && taints(t)) this.note("read_untrusted", { label: "untrusted", data: classOf(t)?.data.emits ?? "D3", from: [`tool:${t.name}`] });
    }
  }

  /**
   * Execution-time check, repeated for every call and independent of what was offered: a known permission held by the role, and a contract
   * classification. Unknown permission, unclassified tool or a role without the permission is a denial. Reads are never blocked by taint.
   */
  check(t: ToolDefn): Admission | null {
    if (!authorizePerm(this.role, t.perm)) return "permission";
    const c = classOf(t);
    if (!c) return "unclassified";
    if (t.kind === "read") return null;
    return offerBlock(c, this.role, "chat", offerStateFromLedger(this.ledger));
  }

  /** What a call returned. Anything that quotes a roster name the user did not type was written by other people and taints, whichever tool it came from. */
  record(t: ToolDefn | null, name: string, out: string) {
    const said = this.userText.toLowerCase();
    if (this.boundary.namesIn(out).some((n) => !said.includes(n.toLowerCase()))) {
      this.note("read_untrusted", { label: "untrusted", data: "D2", from: [`quote:${name}`] });
      return;
    }
    if (t && t.kind === "read" && !taints(t)) {
      const l: Lineage = { label: "trusted", data: classOf(t)?.data.emits ?? "D3", from: [`tool:${t.name}`] };
      this.reads.push({ text: out, lineage: l });
      this.note("read_own", l);
    }
  }

  /** Field-level provenance of a prepared payload, for the card's badges and the stored origin. */
  provenance(payload: Record<string, unknown>): Provenance {
    const said = this.userText.toLowerCase();
    const fields: Record<string, FieldSource> = {};
    const parts: Lineage[] = [];
    for (const [k, v] of Object.entries(payload)) {
      let src: FieldSource = "derived";
      let l: Lineage = this.lineage;
      if (typeof v === "string" && v.trim() && said.includes(v.trim().toLowerCase())) {
        src = "you";
        l = CLEAN;
      } else if (typeof v === "string" || typeof v === "number") {
        const hit = this.reads.find((r) => r.text.includes(String(v)) && String(v).length >= 2);
        if (hit) {
          src = "records";
          l = hit.lineage;
        }
      }
      fields[k] = src;
      parts.push(l);
    }
    const merged = parts.length ? mergeLineage(...parts) : CLEAN;
    // The label of the card is the label of the whole turn: a field typed by the user does not wash a tainted turn clean.
    const lineage = mergeLineage(merged, { label: this.lineage.label, data: "D0", from: [] });
    const badges = (["you", "records", "derived"] as const).filter((s) => Object.values(fields).includes(s)).map((s) => BADGE[s]);
    return { label: lineage.label, data: lineage.data, badges, fields, from: [...lineage.from] };
  }
}

// ---------------------------------------------------------------------------------------------
// Pending-action origin: what a stored card is bound to
// ---------------------------------------------------------------------------------------------
export type Origin = { v: 1; turn: string; step: number; call: string; tool: string; /** the live-object fingerprint the preview showed */ object: string; label: Lineage["label"]; provenance: Provenance; mac: string };
export type OriginInput = { turn: string; step: number; call: string; provenance: Provenance };

type MacParts = { id: string; userId: string; tool: string; payloadHash: string; turn: string; step: number; call: string; object: string; label: string };
const macOf = (p: MacParts) => createHash("sha256").update(["origin1", p.id, p.userId, p.tool, p.payloadHash, p.turn, p.step, p.call, p.object, p.label].join("\n")).digest("hex");

/** Seals an origin to one card row. The id is part of the seal, so an origin copied onto another card does not verify. */
export function sealOrigin(row: { id: string; userId: string; tool: string; payloadHash: string }, o: OriginInput, object: string): Origin {
  const label = o.provenance.label;
  return { v: 1, turn: o.turn, step: o.step, call: o.call.slice(0, 80), tool: row.tool, object, label, provenance: o.provenance, mac: macOf({ ...row, turn: o.turn, step: o.step, call: o.call.slice(0, 80), object, label }) };
}
/** The same origin re-sealed for a refreshed object fingerprint (the card showed new live state and was re-armed). */
export const resealOrigin = (row: { id: string; userId: string; tool: string; payloadHash: string }, o: Origin, object: string): Origin => ({ ...o, object, mac: macOf({ ...row, turn: o.turn, step: o.step, call: o.call, object, label: o.label }) });

/** Why a stored card may not run, or null. Fail closed: a missing, malformed, foreign, re-pointed or influenced origin is a refusal. */
export function originProblem(row: { id: string; userId: string; tool: string; payloadHash: string; binding: string; origin: unknown }): string | null {
  const o = row.origin as Partial<Origin> | null | undefined;
  if (!o || typeof o !== "object" || o.v !== 1) return "no origin";
  if (typeof o.turn !== "string" || !/^turn_[0-9a-f-]{36}$/.test(o.turn) || !Number.isInteger(o.step) || (o.step as number) < 1 || typeof o.call !== "string" || typeof o.object !== "string" || typeof o.mac !== "string") return "malformed origin";
  if (o.tool !== row.tool) return "origin is for another tool";
  if (o.label !== "trusted") return "prepared from untrusted input";
  if (o.object !== row.binding) return "object version does not match";
  if (o.mac !== macOf({ id: row.id, userId: row.userId, tool: row.tool, payloadHash: row.payloadHash, turn: o.turn, step: o.step as number, call: o.call, object: o.object, label: o.label })) return "origin seal does not match";
  return null;
}
