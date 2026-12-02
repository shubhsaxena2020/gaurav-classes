import { makeDemoPdf } from "./pdf";

/**
 * The tiny PDFs the demo seed refers to. Their rows live in the database but the demo file store is per-server-instance memory,
 * so every instance rebuilds these on demand (a cold instance, or a database seeded from another process, still serves them).
 */
export const DEMO_SEED_FILES: Record<string, () => Buffer> = {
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
