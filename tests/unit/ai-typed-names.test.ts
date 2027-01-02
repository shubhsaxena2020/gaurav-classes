import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { students } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { download } from "@/server/ai/agent/documents/download";
import { readBack } from "@/server/ai/agent/documents/verify";
import type { ChatLlm, ChatMessage } from "@/server/ai/agent/llm";

let db: DB, surname: string, pupil: string;
beforeAll(async () => {
  db = await createTestDb("multi");
  await setSwitch(db, makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), DEMO_IDS.geeta, "assistant", true);
  const rows = await db.select().from(students);
  pupil = rows.find(r => r.branchId === DEMO_IDS.geeta && / Verma$/.test(r.name))!.name;
  surname = "Verma";
}, 120_000);

const order = () => "Draft an appointment letter for a new receptionist, Nisha " + surname + ", salary 14000 a month, joining 1 February, as a Word file.";

it("prints a typed new name in full while no student name is sent to the model", async () => {
  const sent: ChatMessage[][] = [];
  const llm: ChatLlm = { name: "scripted", model: "scripted", async chat(messages) {
    sent.push(messages);
    if (String(messages[0].content).startsWith("TASK:")) return { content: "{}", toolCalls: [] };
    // The model writes back what it was given, the reference in the surname's place.
    const asked = String(messages.findLast(m => m.role === "user")!.content);
    const name = /Nisha (\[[A-Z]+_[a-z]{5}_\d+\]|\w+)/.exec(asked)![0];
    return { content: "", toolCalls: [{ id: "c1", type: "function", function: { name: "make_file", arguments: JSON.stringify({ format: "docx", title: "Appointment Letter", layout: "letter", complete: true, blocks: [
      { type: "paragraph", text: "Dear " + name + "," },
      { type: "fields", labels: ["Position", "Joining date", "Salary"], values: ["Receptionist", "1 February 2027", "₹14,000 per month"] },
    ] }) } }] };
  } };
  const scope = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  const result = await runTurn({ db, scope, ip: "", llm }, order());
  const everything = JSON.stringify(sent);
  expect(everything).not.toContain(surname);
  expect(everything).not.toContain(pupil);
  const card = result.cards.find(c => c.type === "file");
  expect(card?.type).toBe("file");
  const bytes = await (await download(db, scope, (card as { href: string }).href.split("/").pop()!, false))!.arrayBuffer();
  const text = (await readBack(new Uint8Array(bytes), "docx")).sections.map(s => s.heading + " " + s.text).join("\n");
  expect(text).toContain("Dear Nisha " + surname + ",");
  expect(text).toContain("₹14,000");
  expect(text).not.toContain("____________________________,");
}, 120_000);
