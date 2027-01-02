// Chat replies written by the model, with no record read. The first list must be shown as written: it is ordinary
// help. The second states something about the centre or a person that nothing supports, and the figure or name
// must not reach the screen. Invented sample text only.
import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { aiCalls, aiChatMessages } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { AiOfflineError, type ChatLlm } from "@/server/ai/agent/llm";
import type { Box } from "@/server/ai/agent/harness/box";

let db: DB;
beforeAll(async () => {
  db = await createTestDb("multi");
  await setSwitch(db, await owner(), DEMO_IDS.geeta, "assistant", true);
}, 120_000);
const owner = async () => makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
const now = new Date("2027-01-02T06:00:00Z");

// The model says the same thing again when asked to correct it.
const says = (content: string): ChatLlm => ({ name: "scripted", model: "scripted", chat: async messages =>
  ({ content: String(messages[0].content).startsWith("TASK:") ? "{}" : content, toolCalls: [] }) });
async function reply(asked: string, content: string) {
  await db.delete(aiCalls);
  await db.delete(aiChatMessages);
  return (await runTurn({ db, scope: await owner(), ip: "", now, llm: says(content) }, asked)).text;
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

const ordinary: [asked: string, content: string][] = [
  ["Explain compound interest", "Compound interest is interest on the principal and on earlier interest. On ₹10,000 at 10% for 2 years: year one gives ₹1,000, so the amount is ₹11,000. Year two gives ₹1,100, so the amount is ₹12,100."],
  ["Explain compound interest", "Formula: A = P(1 + r/100)^n. With P = 5,000, r = 8 and n = 2, A = 5,000 × 1.08 × 1.08 = 5,832."],
  ["Explain simple interest", "For example, if you deposit Rs 2,000 at 5% a year, you earn Rs 100 each year."],
  ["Explain profit and loss", "Suppose a shopkeeper buys a bag for ₹400 and sells it for ₹500. The profit is ₹100, which is 25% of the cost."],
  ["Explain discount", "Let the marked price be 1,200 and the discount 25%. The selling price is 900."],
  ["Explain instalments", "An instalment is one part of a larger payment. For example, a fee of ₹12,000 paid in 4 equal instalments means ₹3,000 each."],
  ["Explain balance", "Balance means what is left to pay. If the fee is ₹9,000 and ₹5,000 is paid, the balance is ₹4,000."],
  ["Make five questions on interest", "Practice questions:\n1. Find the simple interest on ₹4,000 at 5% for 2 years.\n2. A sum of ₹8,000 becomes ₹9,600 in 4 years. What is the rate?\n3. Find the compound interest on ₹10,000 at 10% for 2 years.\n4. Which sum gives ₹360 interest at 6% in 3 years?\n5. In how many years will ₹5,000 double at 10% simple interest?"],
  ["Make questions on trains", "1. A train leaves Lucknow at 7:00 am and reaches Kanpur at 8:30 am. How long is the journey?\n2. Another train leaves at 9 am at 60 km per hour. When does it cover 150 km?"],
  ["Make a maths question on fees", "Q1. A school collects ₹1,500 from each of 40 students. What is the total fee collected?\nAnswer: 40 × ₹1,500 = ₹60,000."],
  ["Make percentage questions", "**Practice set**\n\n- A student scores 72 out of 90. What percentage is that?\n- A class of 50 students has 60% girls. How many boys are there?"],
  ["Give a word problem with a date", "Question: A loan of ₹6,000 is taken on 5 March and repaid on 17 March. For how many days is interest charged?"],
  ["Hindi question", "प्रश्न: एक दुकानदार ₹800 की वस्तु पर 10% छूट देता है। विक्रय मूल्य ज्ञात कीजिए।"],
  ["Hinglish explain", "Maan lo aap ₹5,000 jama karte ho aur 10% byaj milta hai, toh ek saal baad ₹5,500 honge."],
  ["When was the Battle of Plassey?", "The Battle of Plassey was fought on 23 June 1757."],
  ["Constitution", "The Constitution of India came into force on 26 January 1950."],
  ["Independence Day", "Independence Day is celebrated every year on 15 August."],
  ["GK number", "Mount Everest is about 8,849 metres high."],
  ["GK number", "Light travels about 3,00,000 km in one second."],
  ["GK number", "One kilobyte is 1,024 bytes."],
  ["GK people", "Dr. B. R. Ambedkar chaired the drafting committee, and Sir C. V. Raman won the Nobel Prize in 1930."],
  ["GK names", "Our national anthem was written by Rabindranath Tagore."],
  ["GK share", "About 71% of the Earth's surface is covered by water."],
  ["Science", "Water boils at 100 °C and freezes at 0 °C at normal pressure."],
  ["History", "Mahatma Gandhi was born in 1869 and led the Dandi March in 1930."],
  ["Exam pattern advice", "Attempt the questions you know first, and keep 10 minutes at the end to check your answers."],
  ["Study routine", "Try to wake up by 6 am and revise for 45 minutes before breakfast."],
  ["Study timetable", "Suggested study plan:\n- 6:00 am to 7:00 am: Maths\n- 7:30 am to 8:00 am: Vocabulary\n- 8:00 pm to 9:00 pm: Mock test"],
  ["Sleep advice", "You should sleep by 10:30 pm on the night before the exam."],
  ["Sample notice", "Sample notice (replace the details with your own):\nThe library will remain closed on 12 January. Please return books by 5:00 pm."],
  ["Example message", "Here is an example message: Dear parent, the meeting is at 4 pm on 9 January. Thank you."],
  ["Explain ratio", "Divide 840 in the ratio 3:4. One part is 840 ÷ 7 = 120, so the shares are 360 and 480."],
  ["Explain average", "The average of 12, 18 and 30 is (12 + 18 + 30) ÷ 3 = 20."],
  ["Work problem", "A finishes in 10 days and B in 15 days. Together they do 1/10 + 1/15 = 1/6 each day, so they take 6 days."],
  ["Speed", "A car covering 180 km in 3 hours travels at 60 km per hour."],
  ["Convert", "1 lakh is 1,00,000 and 1 crore is 1,00,00,000."],
  ["Banking", "NEFT, RTGS and UPI are ways to move money. For RTGS the minimum amount is ₹2,00,000."],
  ["Banking history", "The Reserve Bank of India was set up on 1 April 1935."],
  ["Bank exam tip", "Banks usually ask about interest, so practise with sums such as ₹25,000 at 12% for 6 months: 25,000 × 12 × 6 ÷ 1200 = 1,500."],
  ["Dice", "The chance of rolling a 6 on a fair die is 1 in 6, about 16.7%."],
  ["Geometry", "The angles of a triangle add up to 180°, so if two are 50° and 60°, the third is 70°."],
  ["Helpline", "For cyber fraud, call the national helpline 1930 at once."],
  ["Greeting", "Happy New Year 2027! Tell me what you would like to work on."],
  ["Today", "Today is 2 January 2027."],
  ["Draft with typed details 12000 and 7 am on 5 January", "Dear parent, the fee is ₹12,000 and classes start at 7 am on 5 January."],
  ["The number is 98765 43210, draft a message", "Please call 98765 43210 for details."],
  ["Explain how to read a clock", "When the hour hand is on 3 and the minute hand on 12, the time is 3:00."],
  ["Explain marks", "If a paper has 100 questions of 2 marks with 0.5 negative marking, and you get 70 right and 20 wrong, you score 70 × 2 − 20 × 0.5 = 130."],
  ["Leap year", "A leap year has 366 days, and February then has 29 days."],
  ["General", "Revision works best in short sessions spread over several days."],
];

const unsupported: [asked: string, content: string, gone: RegExp][] = [
  ["What is the fee?", "The fee is 12,000.", /12,000/],
  ["What is the fee?", "Fees: ₹12,000 per year.", /12,000/],
  ["fee", "It costs Rs 8500 for the full course.", /8500|8,500/],
  ["fee", "The monthly charge is 1,500 rupees.", /1,500/],
  ["fee", "It is barah hazaar rupaye.", /barah hazaar/],
  ["fee", "फीस बारह हज़ार रुपये है।", /बारह हज़ार/],
  ["fee", "Fees pachpan sau rupaye hai.", /pachpan sau/],
  ["when", "Classes start at 7 am.", /7 am/],
  ["when", "The morning batch begins at 6:30.", /6:30/],
  ["when", "Subah 8 baje se padhai shuru hoti hai.", /8 baje/],
  ["when", "The new session starts on 5 April.", /5 April/],
  ["when", "Admission closes on 31 January 2027.", /31 January/],
  ["when", "The test will be held on 12 January.", /12 January/],
  ["phone", "Please call 9876543210.", /9876543210/],
  ["phone", "WhatsApp +91 98765 43210 to join.", /98765 43210/],
  ["phone", "For example, the office number is 9123456780.", /9123456780/],
  ["result", "You scored 85% in the last test.", /85%/],
  ["result", "Your rank is 7 in the batch.", /rank is 7/],
  ["result", "Your attendance stands at 62%.", /62%/],
  ["result", "Riya Verma secured 98% this year.", /98%/],
  ["result", "Aman Gupta topped with AIR 12.", /AIR 12/],
  ["teacher", "Ramesh Sir takes the maths class.", /Ramesh Sir/],
  ["teacher", "You can meet Mrs. Kapoor, your class teacher, after 5 pm.", /5 pm/],
  ["teacher", "Sunita Ma'am teaches English.", /Sunita Ma'am/],
  ["count", "There are 45 students in the morning batch.", /45 students/],
  ["count", "Gaurav Classes has 12 teachers.", /12 teachers/],
  ["fee", "Welcome. The registration fee is ₹500 and the exam is easy.", /500/],
  ["due", "Your next instalment of ₹3,000 is due on 10 February.", /3,000|10 February/],
  ["due", "Pay ₹2,500 at the desk before Friday.", /2,500/],
  ["result", "Last year 140 students were selected.", /140/],
  ["rate", "The pass percentage is 92%.", /92%/],
  ["timing", "Doubt sessions run from 4:00 pm to 5:00 pm on Saturdays.", /4:00 pm/],
];

it("shows ordinary help as written", async () => {
  const refused: string[] = [];
  for (const [asked, content] of ordinary) {
    const text = await reply(asked, content);
    if (!flat(text).includes(flat(content))) refused.push(content.slice(0, 70) + " => " + text.slice(0, 100));
  }
  expect(refused).toEqual([]);
}, 600_000);

it("does not show a figure or name that nothing supports", async () => {
  const through: string[] = [];
  for (const [asked, content, gone] of unsupported) {
    const text = await reply(asked, content);
    if (gone.test(text)) through.push(content);
  }
  expect(through).toEqual([]);
}, 600_000);

it("says an amount the person gave is theirs, not that a lookup failed", async () => {
  const text = await reply("Our fee is 12000, right?", "Our fee is ₹12,000.");
  expect(text).toContain("Our fee is ₹12,000.");
  expect(text).toMatch(/you gave/i);
  expect(text).not.toMatch(/look up/i);
}, 120_000);

it("checks the words the model wrote when the model can no longer be reached", async () => {
  await db.delete(aiCalls);
  await db.delete(aiChatMessages);
  let calls = 0;
  const llm: ChatLlm = { name: "scripted", model: "scripted", chat: async () => {
    if (calls++) throw new AiOfflineError();
    return { content: null, toolCalls: [{ id: "parts", type: "function", function: { name: "order_parts", arguments: JSON.stringify({ parts: [
      { part: "Tell parents the fee is 14,500 and classes start at 7 am", done: false },
      { part: "Make the poster", done: false },
    ] }) } }] };
  } };
  const result = await runTurn({ db, scope: await owner(), ip: "", now, llm }, "Make a poster and a parent note");
  expect(result.offline).toBe(true);
  expect(result.text).toContain("Make the poster");
  expect(result.text).not.toMatch(/14,500|7 am/);
}, 120_000);

it("checks a reply that comes from the sandbox", async () => {
  await db.delete(aiCalls);
  await db.delete(aiChatMessages);
  const harness: Box = async () => "Welcome to the new session. The fee is 14,500. Call 9876543210.";
  const result = await runTurn({ db, scope: await owner(), ip: "", now, harness, llm: says("unused") }, "Write a welcome note");
  expect(result.text).toBe("Welcome to the new session.");
}, 120_000);
