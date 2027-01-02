import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { students, userBranches, users } from "@/db/schema";
import { branchCond, type Scope } from "../scope";
import type { ChatLlm, ChatMessage, ChatResult } from "./agent/llm";
import { AiProviderError } from "./provider";

/**
 * THE data-minimisation boundary. Every byte that is sent to a language model (assistant, test generator, MCQ drafts, fee reminders and
 * every future tool) must go through a Boundary: callModel() and runAi() apply it for you, and guardLlm() wraps a raw ChatLlm for anything
 * else. Do not call a ChatLlm or AiProvider any other way.
 *
 * What it does, on the actual outbound messages (not on a log copy):
 *  - student names of the caller's roster (full names and each name part of 3+ letters) become opaque references that are random per run
 *    ([STU_kfjqx_1]), so two runs cannot be linked and the model never learns a real name. Name parts that stand together are one
 *    reference: "Aditi Verma" is one person, also when the roster only knows an Aditi and a Verma apart;
 *  - the full name of a member of staff stays as it is, also when a student shares a part of it (a student with the very same name wins);
 *  - phone-like digit runs and e-mail / UPI-style handles become references too (the model can still pass them to a tool and the server puts
 *    the real value back, because it must be able to add a student by the number the user typed);
 *  - what comes back from the model (the answer text and the tool-call arguments) is rehydrated locally, so the user and the tools see real values.
 * After scrubbing, the serialised request is checked again; if anything identifiable is still in it, the call fails closed and nothing is sent.
 *
 * Not covered, by design of the input: a name the staff member types for someone who is not in the roster yet (a student being added) cannot be
 * recognised as a name by a program; it travels as part of that user's own message.
 */
export type InboundMode = "restore" | "neutral";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g;
/** 7+ digits in a row, or phone-style groups (98765 43210, 987-654-3210). Not an ISO date (2026-12-20), not an amount with commas. */
// A bare JSON number of 7 to 9 digits is a total of a table (10 lakh rupees and more). Contacts are stored as text and mobiles have 10 digits.
const PHONE_LIKE = /(?<!\d)(?!(?<=\\?":(?:\[(?:(?:-?\d+(?:\.\d+)?|null),)*)?-?)\d{7,9}(?:\.\d+)?[,}\]])(?:\+\d{1,3}[\s-]?)?(?:\d{7,}|\d{3,5}[\s-]\d{3,5}(?:[\s-]\d{2,5})?)(?!\d)/g;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const key = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();
const REF = /\[?\b(STU|PHONE|EMAIL)_([a-z]{5})_(\d+)\]?/g;
const NEUTRAL: Record<string, string> = { STU: "the student", PHONE: "the number", EMAIL: "the address" };

/** Ordinary words that can be a part of a made-up or demo name. As a part on its own each is left alone (a full name is always hidden). */
const COMMON = new Set(["student", "students", "demo", "pupil", "class", "batch", "test", "admin", "teacher", "parent", "the", "and", "mr", "mrs", "miss", "user", "name"]);

export class DataBoundaryError extends AiProviderError {}

type Kind = "STU" | "PHONE" | "EMAIL";

export class Boundary {
  readonly salt = [...randomBytes(5)].map((b) => String.fromCharCode(97 + (b % 26))).join("");
  private readonly byReal = new Map<string, string>();
  private readonly byRef = new Map<string, string>();
  private readonly seq: Record<Kind, number> = { STU: 0, PHONE: 0, EMAIL: 0 };
  private readonly known = new Map<string, string>();
  private readonly full = new Set<string>();
  private readonly parts = new Set<string>();
  private readonly staff = new Set<string>();
  private nameRe: RegExp | null = null;
  private all: RegExp = this.build(false);
  private readonly contact = this.build(false);
  readonly inbound: InboundMode;

  constructor(opts: { names?: Iterable<string>; staff?: Iterable<string>; inbound?: InboundMode } = {}) {
    this.inbound = opts.inbound ?? "restore";
    for (const name of opts.staff ?? []) if (/\S\s+\S/.test(name.trim())) this.staff.add(key(name));
    if (opts.names) this.addNames(opts.names);
  }

  /** Adds names to be hidden. Safe to call again mid-run (for example for a student a tool just created). */
  addNames(names: Iterable<string>) {
    for (const name of names) {
      const clean = name.replace(/\s+/g, " ").trim();
      if (clean.length < 2) continue;
      this.known.set(key(clean), clean);
      this.full.add(key(clean));
      for (const part of clean.split(" ")) if (part === clean || (part.length >= 3 && !COMMON.has(key(part)))) {
        this.parts.add(key(part));
        if (!this.known.has(key(part))) this.known.set(key(part), part);
      }
    }
    this.nameRe = this.full.size ? new RegExp(this.nameSource(), "giu") : null;
    this.all = this.build(this.full.size > 0);
  }

  /** Full names first and longest first, so "Aarav Demo Sharma" is one reference and not three. Then any run of name parts, as one. */
  private nameSource() {
    const words = (names: Iterable<string>) => [...names].sort((a, b) => b.length - a.length).map((k) => k.split(" ").map(esc).join("\\s+")).join("|");
    const part = `(?:${words(this.parts)})(?![\\p{L}\\p{N}])`;
    const full = [...new Set([...this.full, ...this.staff])].filter((k) => k.includes(" "));
    return `(?<![\\p{L}\\p{N}])(?:${[full.length ? `(?:${words(full)})(?![\\p{L}\\p{N}])` : "", this.parts.size ? `${part}(?:\\s+${part})*` : ""].filter(Boolean).join("|")})`;
  }

  /** The full name of a member of staff that no student has. */
  private isStaff = (found: string) => this.staff.has(key(found)) && !this.full.has(key(found));

  /** One pass over the text (e-mail, then phone-like, then names), so a reference that was just written is never scanned again. */
  private build(names: boolean) {
    return new RegExp(`(${EMAIL.source})|(${PHONE_LIKE.source})${names ? `|(${this.nameSource()})` : ""}`, "giu");
  }

  private refFor(kind: Kind, real: string): string {
    const key = `${kind}\u0000${real.toLowerCase()}`;
    const have = this.byReal.get(key);
    if (have) return have;
    const ref = `[${kind}_${this.salt}_${++this.seq[kind]}]`;
    this.byReal.set(key, ref);
    this.byRef.set(ref, real);
    return ref;
  }

  /** Text on its way to the model. */
  out(text: string): string {
    return text.replace(this.all, (m, email?: string, phone?: string) => (email ? this.refFor("EMAIL", m) : phone ? this.refFor("PHONE", m) : this.isStaff(m) ? m : this.refFor("STU", this.known.get(key(m)) ?? m.split(/\s+/).map((w) => this.known.get(key(w)) ?? w).join(" "))));
  }

  /** Text that came back from the model, with references swapped for the real values (or for neutral words when this run must not restore). */
  in(text: string): string {
    return text.replace(REF, (m, kind: string, salt: string, n: string) => {
      if (salt !== this.salt) return NEUTRAL[kind] ?? m;
      const real = this.byRef.get(`[${kind}_${salt}_${n}]`);
      if (real === undefined) return NEUTRAL[kind] ?? m;
      return this.inbound === "restore" ? real : NEUTRAL[kind] ?? m;
    });
  }

  /** Text of the server's own fixed instructions: no names are looked for in it (a name part may be an ordinary word), but a number or address would still be hidden. */
  outFixed(text: string): string {
    return text.replace(this.contact, (m, email?: string) => (email ? this.refFor("EMAIL", m) : this.refFor("PHONE", m)));
  }

  /** The same on a value of any shape (a tool call's parsed arguments). */
  inDeep<T>(v: T): T {
    if (typeof v === "string") return this.in(v) as unknown as T;
    if (Array.isArray(v)) return v.map((x) => this.inDeep(x)) as unknown as T;
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, this.inDeep(x)])) as unknown as T;
    return v;
  }

  outDeep<T>(v: T): T {
    if (typeof v === "string") return this.out(v) as unknown as T;
    if (Array.isArray(v)) return v.map((x) => this.outDeep(x)) as unknown as T;
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, this.outDeep(x)])) as unknown as T;
    return v;
  }

  /** The messages exactly as they are sent. Content, tool calls and tool results are all covered. */
  outMessages(messages: ChatMessage[]): ChatMessage[] {
    return messages.map((m): ChatMessage => {
      if (m.role === "assistant") return { ...m, content: m.content === null ? null : this.out(m.content), tool_calls: m.tool_calls?.map((c) => ({ ...c, function: { ...c.function, arguments: this.out(c.function.arguments) } })) };
      return { ...m, content: m.role === "system" ? this.outFixed(m.content) : this.out(m.content) };
    });
  }

  /** The model's reply, made real again for this server only. */
  inResult(r: ChatResult): ChatResult {
    return {
      ...r,
      content: r.content === null ? null : this.in(r.content),
      toolCalls: r.toolCalls.map((c) => {
        let args = c.function.arguments;
        try {
          args = JSON.stringify(this.inDeep(JSON.parse(args)));
        } catch {
          args = this.in(args);
        }
        return { ...c, function: { ...c.function, arguments: args } };
      }),
    };
  }

  /** Anything identifiable still in `serialised`? Returns what was found (kinds only, never the values). */
  leaks(serialised: string): string[] {
    const bare = serialised.replace(REF, " ");
    const found: string[] = [];
    if (new RegExp(EMAIL.source).test(bare)) found.push("email");
    if (new RegExp(PHONE_LIKE.source).test(bare)) found.push("phone");
    if (this.namesIn(bare).length) found.push("name");
    return found;
  }

  /** Roster names quoted in this text. Text that quotes a student's name was written by other people (the name came from a form or an import). */
  namesIn(text: string): string[] {
    return this.nameRe ? [...text.matchAll(this.nameRe)].map((m) => m[0]).filter((m) => !this.isStaff(m)) : [];
  }

  /** For the server's own fixed text: no number or address may be in it (names are not looked for, see outFixed). */
  assertNoContact(body: unknown) {
    const text = JSON.stringify(body).replace(REF, " ");
    if (new RegExp(EMAIL.source).test(text) || new RegExp(PHONE_LIKE.source).test(text)) throw new DataBoundaryError("blocked: contact detail in the outbound request");
  }

  /** Fails closed: throws, and nothing is sent, if the request still holds a name, number or address. */
  assertClean(body: unknown) {
    const found = this.leaks(JSON.stringify(body));
    if (found.length) throw new DataBoundaryError(`blocked: identifiable ${found.join("+")} in the outbound request`);
  }
}

/** The request as the provider will receive it, plus the check. Use this and send exactly what it returns. */
export function outbound(b: Boundary, messages: ChatMessage[]): ChatMessage[] {
  const out = b.outMessages(messages);
  // Only the words and arguments are checked: a tool-call id is the provider's own opaque string, not data about anyone.
  const body = (m: ChatMessage) => [m.content, m.role === "assistant" ? m.tool_calls?.map((c) => c.function.arguments) : null];
  b.assertClean(out.filter((m) => m.role !== "system").map(body));
  b.assertNoContact(out.filter((m) => m.role === "system").map(body));
  return out;
}

/** For any code that talks to a ChatLlm directly: the guarded copy sends only minimised messages and returns restored answers. */
export function guardLlm(llm: ChatLlm, b: Boundary): ChatLlm {
  return {
    name: llm.name,
    model: llm.model,
    async chat(messages, opts) {
      return b.inResult(await llm.chat(outbound(b, messages), opts));
    },
  };
}

/** Plain text for a model that is not a chat (system + prompt + payload): the same scrubbing, the same check. */
export function outboundText(b: Boundary, parts: { system: string; prompt: string; payload?: Record<string, unknown> }) {
  const out = { system: b.outFixed(parts.system), prompt: b.out(parts.prompt), payload: parts.payload ? b.outDeep(parts.payload) : undefined };
  b.assertClean({ prompt: out.prompt, payload: out.payload });
  b.assertNoContact(out.system);
  return out;
}

/** Names of the students (and their guardians) in the caller's branches. Nothing else is needed to hide them. */
export async function rosterNames(db: DB, scope: Scope): Promise<string[]> {
  const rows = await db.select({ name: students.name, guardian: students.guardianName }).from(students).where(and(isNull(students.deletedAt), branchCond(scope, students.branchId)));
  return rows.flatMap((r) => [r.name, r.guardian].filter((x): x is string => !!x && x.trim().length > 1));
}

/** Names of the staff who work in the caller's branches. They are not hidden, so that a student's surname does not hide half of a teacher. */
export async function staffNames(db: DB, scope: Scope): Promise<string[]> {
  const rows = await db.selectDistinct({ name: users.name }).from(users).innerJoin(userBranches, eq(userBranches.userId, users.id))
    .where(and(inArray(users.role, ["teacher", "branch_admin"]), isNull(users.deletedAt), branchCond(scope, userBranches.branchId)));
  return rows.map((r) => r.name);
}

/** Prompt bodies are not stored unless AI_LOG_PROMPTS=1; the log keeps counts and provenance only. */
export const loggedPrompt = (text: string, env: NodeJS.ProcessEnv = process.env) => (env.AI_LOG_PROMPTS === "1" ? text.slice(0, 12_000) : "");
