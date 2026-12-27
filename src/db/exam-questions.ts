import { validateQuestion } from "@/server/tests";
import { topics } from "./exam-config";

// Each column within a subject is a different practice round.
const items: [string, string[], number, string][] = [
  ["A price rises by 25% and then falls by 20%. What is the net change?", ["5% rise", "5% fall", "No change", "10% rise"], 2, "Start at 100. The price becomes 125 and then 125 × 0.8 = 100."],
  ["Two sums are in the ratio 5 : 8. Their difference is Rs 126. Find the larger sum.", ["336", "210", "294", "378"], 0, "Three parts equal 126, so eight parts equal 8 × 42 = 336."],
  ["A can finish a job in 12 days and B in 18 days. At constant rates, how many days do they take together?", ["6", "7.5", "9", "7.2"], 3, "Together they finish 5/36 of the job per day. 36/5 = 7.2 days."],
  ["A 180 m train passes a pole in 12 seconds. Find its speed in km/h.", ["45", "54", "60", "72"], 1, "180/12 = 15 m/s. Multiply by 18/5 to get 54 km/h."],
  ["Find the next term if successive differences are consecutive even numbers: 3, 7, 13, 21, 31, ...", ["39", "41", "43", "45"], 2, "The gaps are 4, 6, 8, 10, then 12. Add 12 to 31."],
  ["Ravi walks 6 km north, 8 km east and 6 km south. Where is he relative to his starting point?", ["6 km south", "8 km east", "8 km west", "10 km north"], 1, "The north and south legs cancel, leaving 8 km east."],
  ["Each letter is shifted forward two places in the alphabet. How is BANK coded?", ["DCPM", "CBOL", "DCOM", "DCPN"], 0, "B becomes D, A becomes C, N becomes P and K becomes M."],
  ["In a row of 42 people, Meera is 15th from the left. What is her rank from the right?", ["26th", "27th", "29th", "28th"], 3, "There are 27 people to her right. Including Meera gives 28."],
  ["Complete the sentence: Each of the applicants ___ an identity card.", ["have", "has", "are having", "were having"], 1, "Each is singular and takes has."],
  ["Choose the synonym of concise.", ["Lengthy", "Unclear", "Careless", "Brief"], 3, "Concise means expressing something in few words."],
  ["Complete the sentence: She is proficient ___ mathematics.", ["on", "for", "in", "by"], 2, "Use proficient in with a subject or field of study."],
  ["Choose the correctly spelt word.", ["Accommodation", "Accomodation", "Acommodation", "Accommadation"], 0, "Accommodation has two c's and two m's."],
  ["Which river flows through Kanpur city?", ["Ganga", "Godavari", "Narmada", "Kaveri"], 0, "Kanpur stands on the banks of the Ganga."],
  ["What is the SI unit of electric current?", ["Volt", "Watt", "Ampere", "Ohm"], 2, "The ampere measures current. Volt measures potential difference."],
  ["In which year did the Quit India Movement begin?", ["1919", "1930", "1947", "1942"], 3, "The Quit India resolution was adopted in August 1942."],
  ["Which part of the Constitution of India contains the Fundamental Rights?", ["Part II", "Part III", "Part IV", "Part V"], 1, "Fundamental Rights are set out in Part III, Articles 12 to 35."],
];

export const bank = items.map(([body, options, correct, explanation], i) => {
  const subject = (["Maths", "Reasoning", "English", "GK/GS"] as const)[Math.floor(i / 4)];
  const question = { chapter: topics[subject][i % 4], type: "mcq_single" as const, body, options, answer: { options: [correct] }, explanation };
  validateQuestion(question);
  return { subject, ...question };
});
