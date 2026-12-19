/**
 * Pure parts of the production release gate (scripts/check-release.ts), so they can be tested without a database (R14, RI-02).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentConfigFromEnv } from "../server/ai/agent/llm";
import { isSafeBaseUrl, parseExtraHeaders } from "../server/ai/provider";

export type JournalEntry = { idx: number; when: number; tag: string };
export type LedgerRow = { hash: string; created_at: string | number };

/** The migrations the checked-out release expects: tag, `when` and the sha256 drizzle stores for the file. */
export function expectedMigrations(folder = "drizzle"): (JournalEntry & { hash: string })[] {
  const j = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] };
  return j.entries.map((e) => ({ ...e, hash: createHash("sha256").update(readFileSync(join(folder, `${e.tag}.sql`), "utf8")).digest("hex") }));
}

/**
 * The ledger must reach the release's head: one row per journal timestamp (from 0022 on, which is what this release adds) with the hash of the file in this checkout,
 * and nothing newer than the head. Returns the problems found.
 */
export function ledgerProblems(expected: (JournalEntry & { hash: string })[], rows: LedgerRow[], fromIdx = 22): string[] {
  const out: string[] = [];
  const byWhen = new Map<number, LedgerRow[]>();
  for (const r of rows) byWhen.set(Number(r.created_at), [...(byWhen.get(Number(r.created_at)) ?? []), r]);
  for (const e of expected) {
    if (e.idx < fromIdx) continue;
    const got = byWhen.get(e.when) ?? [];
    if (!got.length) out.push(`migration ${e.tag} is not in the ledger of the runtime database (run npm run db:migrate before promoting)`);
    else if (got.length > 1) out.push(`migration ${e.tag} appears ${got.length} times in the ledger (two runners applied it)`);
    else if (got[0].hash !== e.hash) out.push(`migration ${e.tag} is in the ledger with a different hash than this checkout (the database was migrated from another version)`);
  }
  const head = Math.max(...expected.map((e) => e.when));
  const newer = rows.filter((r) => Number(r.created_at) > head).length;
  if (newer) out.push(`the ledger has ${newer} migration(s) newer than this release (the database is ahead of this checkout)`);
  return out;
}

/** The AI settings a production release needs. With no AI variable at all, the AI features stay off (reported as a warning, not a failure) unless `requireAi`. */
export function aiProblems(env: NodeJS.ProcessEnv, requireAi = false): { problems: string[]; warnings: string[] } {
  const e = { ...env, NODE_ENV: "production" } as NodeJS.ProcessEnv;
  const problems: string[] = [];
  const warnings: string[] = [];
  if (e.AI_PROVIDER === "demo") {
    problems.push("AI_PROVIDER=demo is set: the demo writer must not run in production");
    return { problems, warnings };
  }
  const any = !!(e.AI_BASE_URL || e.AI_API_KEY || e.AI_MODEL || e.AI_AGENT_MODEL || e.AI_ALLOWED_ORIGINS);
  if (!any) {
    (requireAi ? problems : warnings).push("no AI settings: the assistant, test generator and AI helpers stay offline");
    return { problems, warnings };
  }
  if (!e.AI_BASE_URL) problems.push("AI_BASE_URL is missing");
  if (!e.AI_API_KEY) problems.push("AI_API_KEY (provider key) is missing");
  if (!(e.AI_AGENT_MODEL || e.AI_MODEL)) problems.push("AI_MODEL (or AI_AGENT_MODEL) is missing");
  if (!(e.AI_ALLOWED_ORIGINS ?? "").split(",").some((x) => x.trim())) problems.push("AI_ALLOWED_ORIGINS is empty: in production real AI stays offline until the provider origin is listed (e.g. https://opencode.ai)");
  else if (e.AI_BASE_URL && !isSafeBaseUrl(e.AI_BASE_URL, e)) problems.push("AI_BASE_URL is not https on an origin listed in AI_ALLOWED_ORIGINS (origin only, no path or trailing slash)");
  const headers = parseExtraHeaders(e.AI_EXTRA_HEADERS);
  if (!headers) problems.push("AI_EXTRA_HEADERS is not a JSON object of simple header names and string values");
  else {
    let host = "";
    try { host = new URL(e.AI_BASE_URL ?? "").hostname; } catch { /* reported above */ }
    if (host.endsWith("opencode.ai") && !Object.keys(headers).some((k) => k.toLowerCase() === "x-opencode-session")) problems.push('AI_EXTRA_HEADERS lacks the x-opencode-session header OpenCode requires (e.g. {"x-opencode-session":"gaurav-classes-{feature}"})');
  }
  if (!problems.length && !agentConfigFromEnv(e)) problems.push("the chat model configuration is not accepted (check AI_BASE_URL, AI_API_KEY, model and headers)");
  return { problems, warnings };
}
