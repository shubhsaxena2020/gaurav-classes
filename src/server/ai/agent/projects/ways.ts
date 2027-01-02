// Every way the program can ask each type of question: the maker in puzzles.ts first, then the ways that change the
// unknown, the form of the data, or add a step. A question's kind is "skill/type/way".
import { draw, SKILLS, type Maker, type Puzzle, type Skill } from "./puzzles";
import { LOGIC } from "./ways-logic";
import { MONEY } from "./ways-money";
import { RATIO } from "./ways-ratio";
import { WORK } from "./ways-work";

const MORE: Record<Skill, Maker[][]> = { ...WORK, ...RATIO, ...MONEY, ...LOGIC };

export const ways = (skill: Skill, index: number): Maker[] => [SKILLS[skill].makers[index], ...MORE[skill][index]];

// "1 days" reads as a mistake. A list such as "3, 2, 1 units" keeps its plural.
const ONE = /(?<![\d/.,]|\d, |\d and )\b1 ((?:more |other )?(?:day|hour|minute|week|month|year|part|unit|worker|litre|mark|student|coin|degree|place|run|vote|time))s\b/g;
const one = (s: string) => s.replace(ONE, "1 $1");

export function ask(skill: Skill, index: number, way: number, seed: number, hindi: boolean, bodies: Set<string>): Puzzle {
  const made = draw(skill, index, seed, hindi, bodies, ways(skill, index)[way]);
  // Two conclusions from one chain would print it twice.
  return { ...made, body: one(made.body), options: made.options.map(one), steps: [...new Set(made.steps.map(one))] };
}
