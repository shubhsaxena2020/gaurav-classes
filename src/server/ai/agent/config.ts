import base from "./prompt-config.json";

/**
 * The tunable part of the assistant: extra system-prompt rules, tool description overrides and loop limits.
 * It lives in versioned source (prompt-config.json), so a change is an ordinary reviewed commit. `npm run ai:improve` can
 * PROPOSE a change by writing that file after measuring it, but the running app only ever reads what was committed.
 */
export type AgentConfig = { version: number; promptRules: string[]; toolDescriptions: Record<string, string>; loop: { maxSteps: number; maxToolCallsPerStep: number } };

export const AGENT_CONFIG: AgentConfig = base as AgentConfig;

/** A candidate is a partial config laid over a base. Rules are appended, descriptions replaced per tool, loop values replaced. */
export function applyOverrides(cfg: AgentConfig, o: Partial<AgentConfig> | undefined): AgentConfig {
  if (!o) return cfg;
  return {
    version: cfg.version,
    promptRules: [...cfg.promptRules, ...(o.promptRules ?? [])],
    toolDescriptions: { ...cfg.toolDescriptions, ...(o.toolDescriptions ?? {}) },
    loop: { ...cfg.loop, ...(o.loop ?? {}) },
  };
}
