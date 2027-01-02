import { describe, expect, it } from "vitest";
import { KINDS, levelOf } from "@/server/ai/agent/projects/kinds";
import { HINDI_SKILLS, SKILLS, type Skill } from "@/server/ai/agent/projects/puzzles";
import { ask, ways } from "@/server/ai/agent/projects/ways";

describe("every way of asking", () => {
  it("draws every type in at least three ways, with distinct options and real traps", () => {
    const bad: string[] = [];
    for (const skill of Object.keys(SKILLS) as Skill[])
      for (const [index, kind] of KINDS[skill].entries()) {
        const all = ways(skill, index);
        expect(all.length).toBeGreaterThanOrEqual(3);
        for (let way = 0; way < all.length; way++)
          for (const hindi of HINDI_SKILLS.includes(skill) ? [false, true] : [false]) {
            const bodies = new Set<string>();
            let weak = 0;
            try {
              for (let seed = 1; seed <= 25; seed++) {
                const q = ask(skill, index, way, seed * 7919, hindi, new Set());
                const text = q.body + q.options.join("|") + q.steps.join("|") + JSON.stringify(q.data ?? "");
                bodies.add(q.body);
                if (new Set(q.options).size !== 4 || q.answer < 0 || /undefined|NaN|Infinity|\bnull\b|-\d+ (days|km|m)\b/.test(text)) {
                  bad.push(`${skill}/${index}/${way} ${hindi}: ${text}`);
                  break;
                }
                if (q.traps < (levelOf(kind) > 1 ? 2 : 1)) weak++;
              }
              if (weak) bad.push(`${skill}/${index}/${way} ${hindi}: ${weak} of 25 with few real traps`);
            } catch (e) {
              bad.push(`${skill}/${index}/${way} ${hindi}: ${(e as Error).message}`);
            }
          }
      }
    expect(bad).toEqual([]);
  }, 300_000);
});
