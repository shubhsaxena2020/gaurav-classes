import type { Role } from "@/lib/permissions";

// Stable identities let separate demo instances and the pilot refer to the same fictional people.
export const examId = (n: number) => `ec270000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const branchId = examId(0);
export const demoPhone = (n: number) => `90000${String(n).padStart(5, "0")}`;
export function account(n: number, role: Role, name: string) {
  return { id: examId(n), name, role, phone: demoPhone(n), email: `exam.${n}@demo.gauravclasses.test` };
}

export const owner = account(1, "super_admin", "Gaurav Sir");
export const desk = account(2, "branch_admin", "Nidhi Tripathi");
export const teachers = ["Abhishek Verma", "Sana Khan", "Kavita Mishra", "Raghav Singh"].map((name, i) => account(11 + i, "teacher", name));
export const pilotAccounts = [
  { ...owner, label: "Owner" },
  { ...desk, label: "Front desk" },
  { ...teachers[0], label: "Teacher" },
  { ...account(21, "student", "Aditi Tiwari"), label: "Student" },
  { ...account(31, "parent", "Sunita Tiwari"), label: "Parent" },
];

export const topics = {
  Maths: ["Percentages", "Ratio and proportion", "Time and work", "Speed and distance"],
  Reasoning: ["Number series", "Directions", "Coding and decoding", "Ranking"],
  English: ["Agreement", "Vocabulary", "Prepositions", "Spelling"],
  "GK/GS": ["Geography", "General science", "Indian history", "Polity"],
  Hindi: ["Synonyms", "Idioms and phrases"],
  Physics: ["Motion", "Work and energy"],
  "Computer awareness": ["Networks", "Spreadsheets"],
  "Banking awareness": ["Central banking", "Financial inclusion"],
  "UP general knowledge": ["Rivers of Uttar Pradesh", "Districts and crafts"],
  "English literature": ["Poetic devices", "Drama and prose"],
  "Data interpretation": ["Tables", "Bar charts"],
};
export type Subject = keyof typeof topics;
export const courses: { name: string; description: string; subjects: Subject[]; fee: number }[] = [
  { name: "SSC", description: "CGL and CHSL foundation", subjects: ["Maths", "Reasoning", "English", "GK/GS"], fee: 12000 },
  { name: "Bank", description: "PO and clerk preparation", subjects: ["Maths", "Reasoning", "English", "Banking awareness", "Computer awareness", "Data interpretation"], fee: 13500 },
  { name: "Police", description: "UP Police constable and SI", subjects: ["Maths", "Reasoning", "Hindi", "GK/GS", "UP general knowledge"], fee: 9000 },
  { name: "Railway", description: "RRB NTPC and Group D", subjects: ["Maths", "Reasoning", "GK/GS"], fee: 9000 },
  { name: "UPSSSC", description: "PET foundation", subjects: ["Maths", "Reasoning", "Hindi", "English", "GK/GS", "Data interpretation"], fee: 7500 },
  { name: "Airforce", description: "Agniveervayu practice", subjects: ["Maths", "Physics", "English", "Reasoning", "GK/GS"], fee: 10500 },
  { name: "TGT", description: "English subject preparation", subjects: ["English", "English literature"], fee: 12000 },
  { name: "NDA", description: "Mathematics and general ability", subjects: ["Maths", "English", "GK/GS", "Physics"], fee: 15000 },
];
export const groups = [
  "SSC CGL Morning", "Bank PO Morning", "UP Police Foundation", "Railway NTPC", "UPSSSC PET",
  "Airforce Science", "TGT English", "NDA Foundation", "SSC CHSL Evening", "Bank Clerk Evening",
].map((name, i) => ({ id: examId(300 + i), name, course: i % 8, startMin: 360 + i * 90 }));
// Vary batch sizes while keeping the first learners in their walkthrough groups.
export const groupIndex = (i: number) => i < 150 ? i % 10 : [0, 1, 2, 0, 4, 5, 1, 7, 8, 0][i % 10];

export const practice = [
  ["Ratios against the clock", "Complete the set in five minutes. Note where you lose time.", "Your ratio work is accurate. Try the same set in five minutes and note where you lose time."],
  ["Branch deposits", "Split a deposit of Rs 84,000 between two branches in the ratio 3 : 4. Show your check.", "You read the data table well. Check whether each column is in rupees or thousands."],
  ["Training laps", "Two runners complete laps in 4 and 5 minutes. Compare their speeds over the same distance.", "Mark north on your diagram before starting the direction questions."],
  ["Platform practice", "Two trains cover the same distance in 45 and 60 minutes. Find their speed ratio.", "Convert km/h to m/s before using the length of the train."],
  ["Population tables", "Divide 2,400 residents into three age groups in the ratio 2 : 3 : 5. Draw a bar chart.", "Your charts are easier to read now. Label each axis and show the scale."],
  ["Speed and distance", "Two aircraft travel for 30 minutes at 420 and 560 km/h. Compare the distances.", "Show the units on every line. You lost a mark by treating minutes as hours."],
  ["Vocabulary in context", "Finish the vocabulary sheet. Use each synonym in a sentence of your own.", "Good grasp of agreement. Review collective nouns before the next drill."],
  ["Map scales", "A map uses a scale of 1 : 50,000. How far apart are two points 8 cm apart on the map?", "Your method is sound. Convert the final distance from centimetres to kilometres."],
  ["Sharing a bonus", "Share Rs 7,200 in the ratio 5 : 7. Solve it once with parts and once with fractions.", "You spotted the common factor quickly. Try the next exercise without a calculator."],
  ["Cash drawer drill", "A drawer holds Rs 100 and Rs 200 notes in the ratio 3 : 2. Find the total for 40 notes.", "Take care to distinguish the number of notes from the value of the notes."],
];
export const paperId = (batch: number, round: number) => examId(400 + batch * 10 + round);
export const studentId = (i: number) => examId(1000 + i);
export const enrolmentId = (i: number) => examId(2000 + i);
