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
export const paperId = (batch: number, round: number) => examId(400 + batch * 10 + round);
export const studentId = (i: number) => examId(1000 + i);
export const enrolmentId = (i: number) => examId(2000 + i);
