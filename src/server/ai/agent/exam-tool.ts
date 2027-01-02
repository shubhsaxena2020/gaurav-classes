import { z } from "zod";
import { formatDate, isRealDate, todayIST } from "@/lib/money";
import { choice, unused } from "./optional";
import { defineTool, registerTool } from "./tools";
import { sourceGroup } from "./web";
import { deadline, examById, examFacts, examFields, library, readOn } from "./exam-library";
import { lastLook, newerNotices, watched } from "./exam-library/watch";

const ids = library.exams.filter(e => e.values.length).map(e => e.id);
const shown = (iso: string) => isRealDate(iso) ? formatDate(iso) : iso || "not printed";

const input = z.strictObject({
  exam: z.enum(ids as [string, ...string[]]).describe("The exam asked about"),
  fields: unused(z.array(z.enum(examFields)).max(examFields.length)).describe("Only what is asked. Leave out to get everything held for the exam"),
  year: choice(["2027", "2026", "2025", "2024", "2023"]).describe("The exam's cycle year, only when the person names one"),
});

registerTool(defineTool({
  name: "exam_facts", kind: "read", perm: "assistant.use", schema: input,
  description: "Stored facts copied from official documents for these government exams: " + library.exams.filter(e => e.values.length).map(e => e.id + " (" + e.name + ")").join(", ") +
    ". Use it FIRST for any question from a student, parent or staff member about one of them: notification, application or correction dates, exam date, posts, age limit, qualification, height or running test, exam pattern, negative marking, syllabus or cut-off. It is instant and needs no web search. Use research or deep_research only for what this says it does not hold, or for an exam not listed. Not for the centre's own tests, marks or records.",
  async prepare(ctx, { exam: id, fields, year }) {
    const exam = examById(id)!;
    const facts = examFacts(id, { fields, year });
    const newer = await newerNotices(ctx.db, exam);
    const look = watched[id] ? await lastLook(ctx.db, id) : {};
    const today = todayIST(ctx.now);
    const urls = [...new Set(facts.map(f => f.url))];
    const source = (url: string) => "S" + (urls.indexOf(url) + 1);
    const missing = exam.missing.filter(m => (!fields?.length || fields.includes(m.field)) && (!year || m.year === year));
    const empty = (fields ?? []).filter(f => !facts.some(x => x.field === f) && !missing.some(m => m.field === f));
    const group = sourceGroup(ctx);
    for (const url of urls.slice(0, 8)) {
      const f = facts.find(x => x.url === url)!;
      if (!group.card.items.some(i => i.url === url)) group.card.items.push({ url, title: source(url) + " · " + f.title + " · official · " + shown(f.date), quote: f.quote.slice(0, 300) });
    }
    const card = !group.sent && group.card.items.length ? group.card : undefined;
    group.sent ||= !!card;
    return { kind: "answer", card, model: {
      exam: exam.name, asReadOn: shown(readOn(exam)),
      today: shown(today),
      facts: facts.map(f => ({ year: f.year, what: f.label, value: f.value, source: source(f.url), page: f.page,
        ...(f.replacedBy ? { replaced: "A later document gives another figure; use that one and mention the change" } : {}),
        ...(!f.replacedBy && deadline(f, today) ? { deadline: deadline(f, today) } : {}),
        ...(f.scanned ? { scanned: true } : {}) })),
      sources: urls.map(url => { const f = facts.find(x => x.url === url)!; return { id: source(url), title: f.title, dated: shown(f.date), url }; }),
      notFoundOfficially: missing.map(m => ({ year: m.year, what: m.label, lookedIn: m.looked })),
      notHeld: empty,
      ...(newer.length ? { aNewerNoticeMayExist: newer.map(n => ({ title: n.title, date: shown(n.date), url: n.url })) } : {}),
      officialList: exam.list,
      ...(look.looked ? { officialListLastLookedOn: shown(look.looked) } : {}),
      ...(look.failed ? { officialListCheckFailing: "The last look at the official list, on " + shown(look.failed) + ", failed" } : {}),
      instruction: "Answer with these figures only, exactly as printed, naming the cycle year of each. Say 'as read on " + shown(readOn(exam)) +
        "' and that dates, posts and cut-offs can be changed by a later notice on the official list" + (newer.length ? "; say that a newer notice may exist and give its link" : "") +
        ". Where a fact has a deadline note, say it; do not work out days yourself" +
        (look.failed ? ". Say that the daily look at the official list failed, and when it was last looked at successfully (" + (look.looked ? shown(look.looked) : "never") + ")" : "") +
        ". For what is not found or not held, say so or search the web; never fill it from memory.",
    } };
  },
}));
