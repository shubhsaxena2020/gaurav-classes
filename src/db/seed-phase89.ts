import { addDays, todayIST } from "@/lib/money";
import { demoStore } from "@/server/storage";
import { makeDemoPdf } from "@/server/storage/pdf";
import type { DB } from "./index";
import { DEMO_IDS } from "./seed";
import { aiSwitches, announcements, studentNotes } from "./schema";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const DEMO_P89 = {
  annAll: id(2001),
  annGeeta: id(2002),
  annMaths10: id(2003),
  annScience12: id(2004),
  annKalyanpur: id(2005),
  noteDemoPrivate: id(2101),
  noteAaravShared: id(2102),
  noteDiyaPending: id(2103),
  noteKabirShared: id(2104),
  noteAaravPrivate: id(2105),
} as const;

/**
 * Phase 8-9 demo data: announcements at every scope (including a notice for another batch of the same branch, so batch
 * isolation is visible), student notes in every state, and the AI switches (on for Geeta Nagar, off for the others so the
 * "AI is off" message can be seen). Fictional only.
 */
export async function seedComms(db: DB) {
  const ago = (days: number, hour = 9) => new Date(`${addDays(todayIST(), -days)}T${String(hour).padStart(2, "0")}:00:00+05:30`);
  const a = (n: number, branchId: string | null, batchId: string | null, title: string, body: string, createdBy: string, by: string, when: Date, pinned = false) => ({ id: id(n), branchId, batchId, title, body, pinned, createdBy, createdByName: by, createdAt: when });
  await db.insert(announcements).values([
    a(2001, null, null, "Centre closed on Sunday", "All branches stay closed this Sunday for the festival. Regular classes resume on Monday. Please plan your revision.", DEMO_IDS.owner, "Demo Owner", ago(1, 18), true),
    a(2002, DEMO_IDS.geeta, null, "Geeta Nagar: parent meeting on Saturday", "Parents of Geeta Nagar students are invited to a short meeting at 5 PM on Saturday to discuss the term plan.", DEMO_IDS.adminGeeta, "Demo Admin Geeta", ago(2, 11)),
    a(2003, DEMO_IDS.geeta, DEMO_IDS.batchGnMaths10, "Class 10 Morning: bring your geometry box", "Tomorrow's Class 10 Morning session is a practical on constructions. Bring a compass and a protractor.", DEMO_IDS.teacherMath, "Demo Teacher Maths", ago(0, 8)),
    a(2004, DEMO_IDS.geeta, DEMO_IDS.batchGnScience12, "Class 12 Science: lab record due", "Submit your Physics lab record to the Science 12 teacher by Friday.", DEMO_IDS.adminGeeta, "Demo Admin Geeta", ago(1, 10)),
    a(2005, DEMO_IDS.kalyanpur, null, "Kalyanpur: new commerce test series", "A weekly test series for Class 12 Commerce starts next week. Details will follow in your batch.", DEMO_IDS.adminKalyanpur, "Demo Admin Kalyanpur", ago(3, 12)),
  ]);

  const files: Record<string, Buffer> = {
    "notes/demo/demo-private-formulas.pdf": makeDemoPdf("My formula sheet (demo, private)", ["Fictional student note.", "Area of triangle = 1/2 x base x height."]),
    "notes/demo/aarav-algebra-summary.pdf": makeDemoPdf("Algebra summary by Aarav (demo, shared)", ["Fictional student note shared with the batch.", "Move x terms to one side, numbers to the other."]),
    "notes/demo/diya-geometry.pdf": makeDemoPdf("Geometry theorems by Diya (demo, waiting)", ["Fictional student note waiting for the teacher.", "Angle sum of a triangle is 180 degrees."]),
    "notes/demo/kabir-physics.pdf": makeDemoPdf("Physics numericals by Kabir (demo, shared)", ["Fictional student note in another batch.", "v = u + at."]),
    "notes/demo/aarav-private.pdf": makeDemoPdf("Aarav's private doubts list (demo)", ["Fictional private note. Only Aarav can open it."]),
  };
  for (const [k, v] of Object.entries(files)) await demoStore.put(k, v, "application/pdf");
  const note = (n: number, studentId: string, batchId: string, title: string, key: string, status: "private" | "pending" | "shared") => ({
    id: id(n), branchId: DEMO_IDS.geeta, batchId, studentId, title, fileType: "pdf", storageKind: "demo", storageRef: key, sizeBytes: files[key].length, status, reviewedBy: status === "shared" ? DEMO_IDS.teacherMath : null, reviewedAt: status === "shared" ? ago(1) : null, createdAt: ago(2),
  });
  await db.insert(studentNotes).values([
    note(2101, DEMO_IDS.stuDemo, DEMO_IDS.batchGnMaths10, "My formula sheet", "notes/demo/demo-private-formulas.pdf", "private"),
    note(2102, DEMO_IDS.stuAarav, DEMO_IDS.batchGnMaths10, "Algebra summary", "notes/demo/aarav-algebra-summary.pdf", "shared"),
    note(2103, DEMO_IDS.stuDiya, DEMO_IDS.batchGnMaths10, "Geometry theorems", "notes/demo/diya-geometry.pdf", "pending"),
    note(2104, DEMO_IDS.stuKabir, DEMO_IDS.batchGnScience12, "Physics numericals", "notes/demo/kabir-physics.pdf", "shared"),
    note(2105, DEMO_IDS.stuAarav, DEMO_IDS.batchGnMaths10, "My doubts list", "notes/demo/aarav-private.pdf", "private"),
  ]);

  await db.insert(aiSwitches).values([
    { branchId: DEMO_IDS.geeta, feature: "fee_reminder", enabled: true },
    { branchId: DEMO_IDS.geeta, feature: "mcq_generator", enabled: true },
  ]);
}
