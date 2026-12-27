export type Question = { id: string; label: string; hint?: string; banner?: string };
export const groups: { title: string; questions: Question[] }[] = [
  { title: "Centre and address", questions: [
    { id: "address", label: "What is the full address, landmark and postcode?", hint: "Google lists Avon Market, Kakadeo. An earlier note says Namak Factory. Please confirm the location or add a map link." },
    { id: "name", label: "Which name should we use for the centre?", banner: "Gaurav Classes, Kanpur" },
    { id: "phones", label: "Which numbers can families call?", banner: "9956309638, 7897336661", hint: "Add the WhatsApp contact in the note." },
  ] },
  { title: "Courses and fees", questions: [
    { id: "exams", label: "Which exams do you teach?", banner: "SSC, Bank, Police, Railway, UPSSSC, Airforce, TGT, NDA" },
    { id: "fees", label: "What does each course cost and when are instalments due?" },
    { id: "discount", label: "Which discounts are allowed and who approves them?" },
  ] },
  { title: "Batches and timings", questions: [
    { id: "batches", label: "When does each batch meet?", hint: "Include the course, days, start and end times, first date, teacher and seats." },
    { id: "pilot", label: "Which batch should we try first and who will check the register?" },
  ] },
  { title: "Teachers and staff", questions: [
    { id: "teachers", label: "Who teaches each subject and who handles admissions?" },
    { id: "money", label: "Who may see fees, record payments, approve refunds and close the day?", hint: "Owners and centre admins currently share fee access." },
    { id: "experience", label: "How should we describe your teaching experience?", banner: "Gaurav Sir, 15 years of experience, selected in SSC CGL and UPSI" },
  ] },
  { title: "Student list", questions: [
    { id: "register", label: "How many active students are there and where are balances kept?", hint: "Register, spreadsheet or app. Describe the columns only. Who will check opening balances and family permissions?" },
  ] },
  { title: "Bills and GST", questions: [
    { id: "billing", label: "Which billing name, receipt prefix and next number should we use?" },
    { id: "gst", label: "Does GST apply and what rate and bill format has your accountant confirmed?" },
    { id: "upi", label: "Should we show a UPI QR and who will check each payment?", hint: "We can set up payment details separately." },
    { id: "products", label: "Which books or notes will you sell, at what price and how will buyers get them?" },
  ] },
  { title: "Live classes and running costs", questions: [
    { id: "live", label: "Which teaching platform or YouTube channel do you use and who manages it?" },
    { id: "hosting", label: "Who will approve hosting and account costs and look after backups and support?", hint: "Include any preferred website name." },
  ] },
  { title: "Photos and permission", questions: [
    { id: "photos", label: "Who can supply the logo, emblem and photos with permission to use them?" },
  ] },
  { title: "Results we may publish", questions: [
    { id: "results", label: "Which types of results may we show and who will check proof and written permission?", hint: "Describe the rule only. Leave out names, marks and photos." },
  ] },
];

export const questions = groups.flatMap(g => g.questions);
export type Answer = { question: string; answer: string; note: string; later: boolean; confirmed: boolean };
export type Stamp = { version: string; by: string; when: string };
export type SavedAnswer = Answer & Stamp;

export function status(q: Question, a: Answer) {
  if (a.later) return "Decide later";
  if (!a.answer.trim()) return "To agree";
  if (q.banner && !a.confirmed) return "To confirm";
  return "Answered";
}

export const stages = [
  ["Set up the centre", "Confirm the address, courses, fees, timetable and staff access. Approve hosting and backup arrangements."],
  ["Try one batch", "Choose the batch. Check a sample admission, receipt, refund and attendance sheet against your register."],
  ["Open to families", "Approve the balances, permissions and public material. Name a support contact and agree when to switch."],
];
