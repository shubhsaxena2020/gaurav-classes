import { makeDemoPdf } from "./pdf";

/**
 * The tiny PDFs the demo seed refers to. Their rows live in the database but the demo file store is per-server-instance memory,
 * so every instance rebuilds these on demand (a cold instance, or a database seeded from another process, still serves them).
 */
export const DEMO_SEED_FILES: Record<string, () => Buffer> = {
  "demo/percentages.pdf": () => makeDemoPdf("Percentages | Revision", ["Gaurav Classes - Sample", "Percent means per hundred. To find 15%, add 10% and 5%.", "Example: 15% of 360 = 36 + 18 = 54.", "For successive changes, multiply the factors.", "A 20% rise followed by a 10% cut gives 1.20 x 0.90 = 1.08.", "Check: What is 12.5% of 640? Divide by eight to get 80."]),
  "demo/ratio.pdf": () => makeDemoPdf("Ratio and proportion | Five minutes", ["Gaurav Classes - Sample", "Shortcut: Divide by the sum of parts before multiplying.", "1. Divide 720 in the ratio 5 : 7.", "2. Two numbers are in the ratio 3 : 8. Their difference is 45. Find both.", "3. If A : B = 2 : 3 and B : C = 6 : 7, find A : B : C.", "Answers", "1. 720 / 12 = 60 per part. The shares are 300 and 420.", "2. 45 / 5 = 9 per part. The numbers are 27 and 72.", "3. Double the first ratio to match B. The result is 4 : 6 : 7."]),
  "demo/agreement.pdf": () => makeDemoPdf("Agreement | Revision", ["Gaurav Classes - Sample", "Find the subject before choosing the verb.", "Each of the books is new. The subject is each, not books.", "The keys to this room are missing. The subject is keys.", "Try it: One of my friends (is / are) a pilot.", "Answer: is. The subject is one."]),
  "demo/vocabulary.pdf": () => makeDemoPdf("Vocabulary | Five minutes", ["Gaurav Classes - Sample", "Choose the closer synonym in each pair.", "1. Frugal: thrifty or wasteful?", "2. Candid: secretive or frank?", "3. Diligent: hardworking or careless?", "Answers: 1. thrifty  2. frank  3. hardworking"]),
  "demo/algebra-notes.pdf": () => makeDemoPdf("Algebra: linear equations (demo notes)", ["Fictional demo notes for Class 10 Morning.", "1. Solve 2x + 3 = 11  ->  x = 4", "2. Solve 5x - 7 = 3x + 9  ->  x = 8", "Practice: finish exercise 3.1 in your textbook."]),
  "demo/algebra-dpp.pdf": () => makeDemoPdf("Algebra DPP 1 (demo, draft)", ["Fictional daily practice problems.", "Not visible to students until published."]),
  "demo/accounts-notes.pdf": () => makeDemoPdf("Partnership accounts (demo notes)", ["Fictional demo notes for Class 12 Commerce A.", "Profit sharing ratio, interest on capital, drawings."]),
  "notes/demo/demo-private-formulas.pdf": () => makeDemoPdf("My formula sheet (demo, private)", ["Fictional student note.", "Area of triangle = 1/2 x base x height."]),
  "notes/demo/aarav-algebra-summary.pdf": () => makeDemoPdf("Algebra summary by Aarav (demo, shared)", ["Fictional student note shared with the batch.", "Move x terms to one side, numbers to the other."]),
  "notes/demo/diya-geometry.pdf": () => makeDemoPdf("Geometry theorems by Diya (demo, waiting)", ["Fictional student note waiting for the teacher.", "Angle sum of a triangle is 180 degrees."]),
  "notes/demo/kabir-physics.pdf": () => makeDemoPdf("Physics numericals by Kabir (demo, shared)", ["Fictional student note in another batch.", "v = u + at."]),
  "notes/demo/aarav-private.pdf": () => makeDemoPdf("Aarav's private doubts list (demo)", ["Fictional private note. Only Aarav can open it."]),
};

export const demoSeedFile = (key: string): Buffer | null => DEMO_SEED_FILES[key]?.() ?? null;
