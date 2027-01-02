// Every way the program can ask each type of question: the maker in puzzles.ts first, then the ways that change the
// unknown, the form of the data, or add a step. A question's kind is "skill/type/way".
import { draw, SKILLS, type Maker, type Puzzle, type Skill } from "./puzzles";
import { LOGIC } from "./ways-logic";
import { MONEY } from "./ways-money";
import { RATIO } from "./ways-ratio";
import { WORK } from "./ways-work";

const MORE: Record<Skill, Maker[][]> = { ...WORK, ...RATIO, ...MONEY, ...LOGIC };

export const ways = (skill: Skill, index: number): Maker[] => [SKILLS[skill].makers[index], ...MORE[skill][index]];

export function ask(skill: Skill, index: number, way: number, seed: number, hindi: boolean, bodies: Set<string>): Puzzle {
  const made = draw(skill, index, seed, hindi, bodies, ways(skill, index)[way]);
  // Two conclusions from one chain would print it twice.
  return { ...made, steps: [...new Set(made.steps)] };
}
