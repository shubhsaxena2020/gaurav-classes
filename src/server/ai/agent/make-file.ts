import { preset } from "./documents/presets";
import { listBranches } from "@/server/branches";
import { fileResults, revise } from "./documents/revise";
import type { FileCard } from "./events";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { fileRequest, fileSpec, resolveSpec, type DocumentSpec, type Spec } from "./documents/spec";
import { figuresIn, supportedNumbers } from "./answer";
import { aboutCentre, blankFigures, pieces, refusedFigures, repairMessage } from "./figures";
import { layOut, solveAgain, type Asked } from "./documents/exercise";
import { and, isNull } from "drizzle-orm";
import { students } from "@/db/schema";
import { branchCond } from "../../scope";
import { formatDate } from "@/lib/money";
import { hideRefs } from "./display-text";
import { UserError } from "@/lib/errors";
import { createFile } from "./documents/store";
import type { Selection } from "./documents/bank";
import { paperReader } from "./documents/paper";
import { reportDocument } from "./documents/report";
import { meeting } from "./documents/meeting";
import { viewerContext } from "@/server/access";
import { award } from "./documents/records";
import { askFor, checkAnswers } from "./self-check";

export async function makeFile(ctx: ToolCtx & { revisionLabel?: string; parentId?: string }, args: Spec, previousNumbers: number[] = [], state: Selection = {}) {
  if (args.blocks.length === 1 && args.blocks[0].type === "centre_report") {
    if (args.format !== "pdf") throw new UserError("Choose PDF for the monthly centre report.");
    const doc = await (await import("./documents/centre")).centreReport(ctx, args.blocks[0].date);
    return createFile(ctx, doc, args.format, { spec: args, sources: [] });
  }
  if ((ctx.scope.role === "parent" || ctx.scope.role === "student") &&
    args.blocks[0]?.type === "my_progress") {
    const learner = await viewerContext(ctx.db, { id: ctx.scope.userId, role: ctx.scope.role }, ctx.child);
    if (!learner) throw new UserError("Select the learner to make a progress report.");
    const doc = await reportDocument(ctx, { tool: "my_progress", args: { studentId: learner.studentId } });
    return createFile(ctx, { ...doc, landscape: args.landscape }, args.format, {
      spec: { ...args, title: doc.title, blocks: [{ type: "my_progress" }] }, sources: [],
    });
  }
  const shared = args.blocks.length === 1 && args.blocks[0].type === "parents_meeting" ? args.blocks[0] : undefined;
  if (args.format === "pptx" && shared) {
    const doc = await meeting(ctx);
    if (shared.date) doc.subtitle = formatDate(shared.date) + "  /  " + doc.subtitle;
    if (args.slide_limit && args.slide_limit <= 5 && doc.blocks.some(b => b.type === "chart")) doc.blocks.splice(0, 2);
    const card = await createFile(ctx, { ...doc, slideLimit: args.slide_limit }, args.format, { spec: { format: "pptx", title: "Parents’ meeting", slide_limit: args.slide_limit, blocks: [shared] }, sources: [] });
    return { ...card, note: doc.note };
  }
  args = await award(ctx, args);
  // A generic table of debtors must never be printed as a letter to one household.
  const recipients = args.blocks.find(b => b.type === "table" && ctx.results?.get(b.ref)?.source.args.dataset === "fees");
  if (recipients?.type === "table" && (args.layout === "letter" || /\breminders?\b/i.test(args.title) && /\bletters?\b/i.test(args.title))) {
    args = { ...args, layout: undefined, blocks: [{ type: "fee_reminders", ref: recipients.ref }] };
  }
  const results = await fileResults(ctx, args);
  const refs = new Set(args.blocks.flatMap(b => "ref" in b ? [b.ref] : b.type === "stats" ? b.items.map(s => s.ref) : []).map(s => s.toUpperCase()));
  const records = results.all().filter(r => refs.has(r.ref));
  for (const r of records) {
    const filters = r.source.args.filters;
    if (Array.isArray(filters) && filters.some(f => ["batch", "batches"].includes(f.column) && f.op === "contains" && String(f.value).trim().length === 1))
      throw new UserError("Use the full batch name with an exact filter before exporting.");
  }
  if (records.some(r => r.source.args.dataset === "classes") && /\b(?:classes? (?:taken|taught|completed)|teaching hours)\b/i.test(args.title))
    throw new UserError("Scheduled classes are not proof of classes taken. Use teacher_work with from and to, no date filter, and columns teacher and taken.");
  const branchNames = (await listBranches(ctx.db, ctx.scope)).map(b => b.name);
  const centreNames = ["Gaurav", ...branchNames];
  const own = args.blocks.flatMap(b => b.type === "exercise" ? b.items : []);
  const written: Asked[] = [...own, ...args.blocks.flatMap(b => b.type === "questions" && b.new_questions || [])];
  if (own.length) {
    const said = own.map(i => [i.question, ...i.options ?? [], i.answer, i.working].join(" "));
    const roll = await ctx.db.select({ name: students.name }).from(students).where(and(isNull(students.deletedAt), branchCond(ctx.scope, students.branchId)));
    const typed = (ctx.userText ?? "").toLowerCase();
    if (said.some(t => aboutCentre(t, centreNames) || roll.some(r => /\s/.test(r.name.trim()) && !typed.includes(r.name.toLowerCase()) && t.toLowerCase().includes(r.name.toLowerCase()))))
      throw new UserError("A practice question or worked example must use made-up people and places and must not speak of this centre. Change those words and send the same file again.");
  }

  const draft = structuredClone(args);
  const list = pieces(draft, results.all().length > 0, centreNames);
  const conversation = [ctx.userText, ...ctx.recentUserText ?? []].join("\n");
  let cited: string[] = [], blanked = "";
  if (!args.blocks.some(b => b.type === "questions")) {
    const evidence = results.all().map(r => [r.rows.length, r.rows, r.columns.filter(c => c.type === "rupees").map(c =>
      r.rows.reduce((s, row) => s + Math.round(Number(row[c.key]) * 100), 0) / 100)]);
    const found = refusedFigures(list, { evidence: [ctx.userText, "Prior verified amounts and percentages: " + previousNumbers.join(" "),
      JSON.stringify(evidence)].join("\n"), tables: results.all(), typed: conversation, computed: ctx.computed ?? [], pages: ctx.pages ?? [], names: centreNames });
    cited = found.cited;
    if (found.refused.length) {
      // One chance to repair the exact place. After that the file goes out with a blank there, never not at all.
      if (!ctx.blankFigures && !ctx.refused?.some(r => r.title === args.title)) {
        ctx.refused?.push({ title: args.title, size: JSON.stringify(args.blocks).length, spec: args });
        throw new UserError(repairMessage(found.refused));
      }
      blanked = blankFigures(found.refused);
      args = draft;
    }
  }
  for (let i = (ctx.refused?.length ?? 0) - 1; i >= 0; i--) if (ctx.refused![i].title === args.title) ctx.refused!.splice(i, 1);
  const prose = pieces(args, true).map(p => p.text).join("\n");

  let unsure = new Map<number, string>();
  if (written.length && ctx.solve) {
    const solved = await solveAgain(written, ctx.solve);
    if (!solved) ctx.checks?.push("I could not solve the new questions a second time. Check the answer key before you use it.");
    else {
      unsure = solved.differ;
      const numbers = [...unsure.keys()].map(i => i + 1);
      if (numbers.length && !ctx.resolved?.has(args.title)) {
        ctx.resolved?.add(args.title);
        throw new UserError("Solving again without your key gave a different answer for " + [...unsure].map(([i, other]) => "question " + (i + 1) + " (got " + other + ", your key says " + written[i].answer + ")").join(", ") +
          ". Work those again, correct the question or its answer, and send the same file.");
      }
      ctx.checks?.push("I solved " + solved.checked + " of the " + written.length + " new questions a second time without seeing the key: " +
        (numbers.length ? "please check question " + numbers.join(", ") + " yourself, where the two answers differ." : "every one of those matched the key."));
    }
  }
  const exerciseNumbers = own.flatMap(i => figuresIn([i.question, ...i.options ?? [], i.answer, i.working].join(" ")));
  // The paragraphs and list items the model wrote outside an exercise.
  const typed = new Set(args.blocks.flatMap(b => b.type === "paragraph" ? [b.text] : b.type === "list" ? b.items : []));
  const laid = layOut(args, unsure);
  args = laid.paper;
  if (cited.length && !cited.every(url => prose.includes(url))) args = { ...args, blocks: [...args.blocks, ...args.format === "pptx"
    ? [{ type: "speaker_notes" as const, text: ("Sources: " + cited.join(" ")).slice(0, 1500) }]
    : [{ type: "heading" as const, text: "Sources" }, { type: "list" as const, items: cited.slice(0, 20) }]] };
  // What later changes to this file may keep: figures the person gave or code worked out, never a copy of the records.
  const userNumbers = [...new Set([...supportedNumbers(prose, [conversation, ...previousNumbers, ...ctx.computed ?? [],
    ...(ctx.pages ?? []).filter(p => cited.includes(p.url)).map(p => p.text)].join(" ; ")), ...exerciseNumbers])];
  const first = records[0];
  if (first?.source.tool === "person_report" && records.length > 1 &&
      args.blocks.every(b => b.type === "heading" || b.type === "table" && !b.columns && !b.blank_columns && !b.sort_by) &&
      records.every(r => r.source.args.name === first.source.args.name && r.source.tool === "person_report") &&
      records.length === results.all().filter(r => r.source.args.name === first.source.args.name).length) {
    args = { ...args, blocks: [{ type: "person_report", ref: first.ref }] };
  }
  const only = args.blocks.length === 1 && args.blocks[0].type === "person_report";
  const phones = args.blocks.some(b => b.type === "fee_reminders" || b.type === "balance_reminders")
    ? new Map((await listBranches(ctx.db, ctx.scope)).map(b => [b.name, b.phone])) : undefined;
  let person: DocumentSpec | undefined;
  // A learner's practice set is one paper with its answers at the back; nothing else about it is a choice.
  if (ctx.scope.role === "student") args = { ...args, blocks: args.blocks.map(b => b.type === "questions"
    ? { ...b, with_answers: false, solutions: undefined, key_only: false, sets: undefined, omr_only: undefined } : b) };
  const readPaper = paperReader(ctx, state);
  const doc = await resolveSpec(args, results, ctx.now, readPaper, async r => {
    const { name, kind } = r.source.args;
    const share = args.blocks.some(b => b.type === "person_report" && b.for_parents && b.ref.toUpperCase() === r.ref);
    if (share && kind !== "student") throw new UserError("Choose a student for a parent report.");
    if (only && kind === "student" && args.format === "pdf" && args.one_page && typeof name === "string" &&
      ctx.scope.role !== "parent" && ctx.scope.role !== "student") {
      person = await (await import("./documents/bulk")).singleStudent(ctx, name);
      return person.blocks;
    }
    const report = await reportDocument(ctx, share ? { tool: "student_progress", args: { student: name } }
      : { tool: "person_report", args: { name, kind } }, args.format === "xlsx");
    if (only) person = report;
    return report.blocks;
  }, phones);
  ctx.checks?.push(...doc.cuts ?? []);
  const question = args.blocks[0];
  const papers = doc.blocks.filter(b => b.type === "paper");
  const source = papers[0]?.origin;
  const origin = source && [source.bank + (source.released ? " from your released tests, " : " from the bank, ") + source.written + " newly written.",
    (source.repeated ?? 0) + " repeated from recent tests or papers.", source.pattern,
    ...papers.flatMap(p => p.origin?.review.length ? [p.title + " — teacher to check questions " + p.origin.review.join(", ")] : [])].join(" ");
  const warning = papers.flatMap(p => p.warning ? [p.title + " · " + p.warning] : []).join(". ");
  const preview = (card: FileCard) => origin ? { ...card, title: card.title + " · " + origin, origin }
    : warning ? { ...card, title: card.title + " · " + warning } : card;
  if (question.type === "questions" && !question.key_only && question.with_answers) {
    const separate = args.format === "pdf" && question.answer_sheet && ctx.emit;
    const paper: Spec = { ...args, blocks: [{ ...question, with_answers: false, solutions: undefined, answer_sheet: separate ? false : question.answer_sheet }] };
    const key: Spec = { ...args, blocks: [{ ...question, key_only: true, with_answers: false }] };
    if (question.solutions === "separate" && !ctx.emit) throw new UserError("Request the separate solutions from chat.");
    const answers = await resolveSpec(key, results, ctx.now, readPaper);
    const answerKey = await createFile(ctx, answers, args.format, { spec: key, sources: [], edition: state.edition });
    if (question.solutions === "separate") {
      const worked: Spec = { ...args, blocks: [{ ...question, solutions: "only", key_only: true, with_answers: false }] };
      const solutions = await resolveSpec(worked, results, ctx.now, readPaper);
      const card = await createFile(ctx, solutions, args.format, { spec: worked, sources: [], edition: state.edition });
      ctx.emit?.({ type: "card", card });
    }
    if (separate) {
      const sheet: Spec = { ...args, blocks: [{ ...question, with_answers: false, solutions: undefined, omr_only: true }] };
      const omr = await resolveSpec(sheet, results, ctx.now, readPaper);
      const card = await createFile(ctx, omr, args.format, { spec: sheet, sources: [], edition: state.edition });
      separate({ type: "card", card });
      for (const block of doc.blocks) if (block.type === "paper") block.sheet = false;
    }
    const card = await createFile(ctx, doc, args.format, { spec: paper, sources: [], edition: state.edition });
    return { ...preview(card), answerKey };
  }
  const output = person ?? doc;
  output.slideLimit = args.slide_limit;
  output.landscape = args.landscape ?? output.landscape;
  if (args.example && records.some(r => !["query_data", "person_report"].includes(r.source.tool)))
    throw new UserError("Use the example for headings and read the centre records for the rows.");
  const missing = args.example ? await (await import("./documents/example")).applyExample(ctx, args, output) : [];
  // Answers the model wrote itself are solved again before they reach a file. An exercise block was solved above.
  const prosed = own.length ? output.blocks.filter(b => b.type === "heading" || b.type === "paragraph" && typed.has(b.text) ||
    b.type === "list" && b.items.every(item => typed.has(item))) : output.blocks;
  const reworked = typed.size ? await checkAnswers(prosed, askFor(ctx)) : null;
  if (reworked?.fixes.length) {
    const fixed = new Map(reworked.fixes);
    args = { ...args, blocks: args.blocks.map(b => b.type === "paragraph" ? { ...b, text: fixed.get(b.text) ?? b.text }
      : b.type === "list" ? { ...b, items: b.items.map(item => fixed.get(item) ?? item) } : b) };
  }
  const card = await createFile(ctx, output, args.format, { spec: args, parentId: ctx.parentId, userNumbers, edition: state.edition, sources: records.map(({ ref, source }) => ({ ref, source })) });
  const key = laid.key && await createFile(ctx, await resolveSpec(laid.key, results, ctx.now, readPaper), args.format, { spec: laid.key, sources: [], userNumbers, edition: state.edition });
  const withKey = <T extends FileCard>(c: T) => key ? { ...c, answerKey: key } : c;
  if (blanked) {
    ctx.checks?.push(blanked + ".");
    return withKey({ ...card, title: card.title + " · Some figures left blank", note: blanked });
  }
  if (missing.length) {
    const note = "Left blank because no data was available for " + missing.join(", ") + ".";
    return withKey({ ...card, title: card.title + " · " + note, note });
  }
  const check = toCheck(args.blocks);
  if (check) card.title += " · Please check " + check;
  return withKey(reworked ? { ...preview(card), note: reworked.note } : preview(card));
}

/** What a person has to read over: text and tables the assistant wrote itself. Records, headings and blank spaces need no check,
 *  nor does a line or two introducing a list from the records. */
function toCheck(blocks: Spec["blocks"]) {
  const records = blocks.some(b => "ref" in b);
  const written = (type: string) => blocks.filter(b => b.type === type).length;
  const text = blocks.flatMap(b => b.type === "paragraph" ? [b.text] : b.type === "list" ? b.items : []).join(" ");
  const named = [["paragraph", "paragraph"], ["list", "list"]].flatMap(([type, name]) =>
    !written(type) || records && text.length < 240 ? [] : [written(type) === 1 ? name : written(type) + " " + name + "s"]);
  return [named.length ? "the wording of the written " + named.join(" and ") : "", written("own_table") ? "the entries in the written table" : ""].filter(Boolean).join(" and ");
}

registerTool(defineTool({
  name: "make_file", perm: "assistant.use", kind: "read", schema: fileRequest,
  description: "Practice questions, quizzes, worksheets and worked examples you write yourself go in an exercise block, one item per question with its final answer; set worked for examples shown with their working, separate_key when a separate answer key is asked for. In own_table formulas may use SUM, AVERAGE, ROUND, MIN, MAX, COUNT, IF, COUNTIF, SUMIF and RANK, with comparisons and \"text\" (=IF(B2>=20,\"Pass\",\"Fail\"), =RANK(B2,B$2:B$13)); add chart to the own_table when a chart is asked for. A figure may come only from records, the person's words, calculate, an opened page, or be marked (estimate). For a table you compose yourself that is not centre records (duty list, budget, fee structure from the person's figures, stock sheet, comparison) use an own_table block, never a list or blank table: columns and rows, and a cell starting with = is a live formula with A1 references where row 1 is the headings and the first data row is 2 (=B2*C2, =SUM(D2:D6), =ROUND(B2*90%,0)). Write every total, share and discount as a formula instead of working it out. Do not round unless the person asks, so paise and decimals stay. Instalments must add up to the total: every one but the last is =ROUND(total/n,2) and the last is the total minus the others. Write dates as YYYY-MM-DD; a formula may subtract them to count days. Excel keeps the formulas, PDF and Word show the results. When the person gives a number of slides set slide_limit to it (the title slide counts). Put speaker notes in speaker_notes blocks. To match a supplied Word, Excel or PowerPoint with new numbers, use read_attachment then query_data for new rows. Pass example:{file:1,replace:true} and one table of those records in the original format. For a PDF of the preceding records answer use preset previous_answer alone. For homework with deadlines use preset homework_list to include future due dates. For any personal fee statement use preset fee_statement, never my_progress. Use make_file directly, without a lookup, for a named saved paper or key (use questions.test with its full name and sets, never substitute a bank pattern), for ranks (preset wall_ranks), for first-place certificates including ties (preset winner_certificates with batch and test, no lookup), and current balances (preset fee_statement, optional batch, no period filter). Use preset id_cards with batch for eight student IDs per PDF page. For long notes put page_break between each requested page. Large ID and notes PDFs show progress in Open. Use preset dues_by_batch for outstanding balances by batch, balance_letters for every unpaid balance including future instalments, fee_reminders block for overdue only. Use preset monthly_register for a monthly fee register in PDF or Excel. For custom dates, daily receipts, refunds and subtotals use a daily_receipts block referencing ungrouped payments, never grouped net. For summary figures sum received, refunded and net separately. For classes in the future use exact from/to without period. Always call make_file for requested slides, including study advice without centre data or branding. Use preset student_reports for all active students in the background, with a PDF and optional ZIP per batch. Use find_file to open an earlier download by title keywords and date, with refresh to also make a current copy. Use preset alone for standard files, without query_data. wall_ranks prints a one-page rank list from a released test. Supply batch and test separately. A tests lookup only has test details and cannot serve as ranks, salary_sheet gives teacher totals then details, week_timetable needs batch, cash_day is cash only, monthly_register has daily totals, parents_meeting covers the whole centre without asking for a batch, centre_report is the owner’s full coaching report. Use date if needed. Otherwise make downloads with title, blocks and format or formats. To change a download use make_file with edit, never rebuild or query it again. Undo or the version before is edit:{undo:true}. Use edit:{chart_first:true} to move its chart, edit:{exclude_students:[full name]} to omit rows, edit:{add_columns:[phone]} to add phone. For bigger headings use bigger_headings:true and edit:{}. For landscape or Hindi use edit:{} with landscape:true or heading_language:hi. Omit title, format, blocks and unchanged options on edits. edit.batch retains a named batch, edit.month YYYY-MM refreshes the month. Do not repeat the table block when editing. Set heading_language hi for Hindi columns and one_page true for one page. For a whole report use one person_report block referencing the first result, never a series of tables. Set for_parents true on this block for a student report to share with parents. For a top N list set table.top, sort_by and descending. The query limit does not limit a download. Use query_data refs for lists. Never invent rows. For student phone numbers include student_id in the read and phone in the table columns. Phone is looked up privately at export. For a blank monthly attendance sheet use one students or enrolments table with register_month (YYYY-MM) and student, never a separate blank table. Use blank_columns for other write-in columns. To add a signature line pass edit:{} and blocks:[{type:signatures,labels:[Signature]}]. For forms use fields with labels and supplied values, signatures and blank_table. For top N certificates use a released test_results table with max_rank N. Certificate layout accepts a student and course table or Name and Course fields. Letter fields are Name, Position, Branch, Joining date and Reporting time. For timetable posters read the batch timetable first. For parents’ meetings including attendance and exam performance, use only preset parents_meeting. It calculates the figures privately. Do not ask for a batch. For custom slides specify the requested blocks. Use half_page for two letters per page. Use my_progress alone for a family progress report. For fee_reminders, attendance_register, marksheet or daily_receipts use ungrouped fees, attendance (one batch and month), test_results (one test) or payments with all columns. Use questions alone with the batch and test title or exact ID for saved papers or bank for new papers. For a mock pass bank.sections with subject, chapter, count, marks and negative, or bank.pattern. For bilingual bank papers report any shortage. Other shortages can be generated and checked. Report the source counts and review numbers. Use sets [A,B,C,D] if requested, bank.bilingual for paired Hindi and English from the bank, rough_work and answer_sheet for separate pages (PDF answer_sheet with with_answers creates all three downloads in one call, do not repeat, omr_only for just that sheet), with_answers for a separate key, add solutions:separate for worked solutions in a third file, or key_only for just the key.",
  async prepare(ctx, args) {
    if (args.preset === "student_reports") {
      const { startReports, scheduleReports } = await import("./documents/bulk");
      const card = await startReports(ctx, args.date);
      await scheduleReports(ctx.db, card.href.split("/").pop()!, ctx.scope.userId);
      return { kind: "answer", card, summary: card.title, model: { queued: true, progress: card.title } };
    }
    if (args.edit?.undo) {
      const { plan } = await (await import("./documents/replay")).savedPlan(ctx, undefined, args.edit.target);
      const id = plan.recipe.parentId;
      if (!id) throw new UserError("There is no earlier version of this file.");
      const [card] = await (await import("./documents/history")).findFiles(ctx, "", undefined, undefined, id);
      return { kind: "answer", card, summary: "Previous version", model: { restored: true, format: card.format } };
    }
    if (args.find_file) {
      const { title, date, from, to, refresh } = args.find_file;
      const matches = await (await import("./documents/history")).findFiles(ctx, title, date ?? from, date ?? to);
      const card = matches[0];
      if (!refresh || matches.length > 1) {
        for (const other of matches.slice(1)) ctx.emit?.({ type: "card", card: other });
        return { kind: "answer", card, summary: "Original downloads", model: { found: matches.length, chooseBeforeRefresh: refresh && matches.length > 1 } };
      }
      const saved = await (await import("./documents/replay")).replay(ctx, card.href.split("/").pop());
      const copy = await makeFile({ ...ctx, results: saved.results }, saved.spec, saved.userNumbers, { edition: saved.edition });
      ctx.emit?.({ type: "card", card });
      return { kind: "answer", card: copy, summary: "Current copy", model: { found: true, date, refreshed: true } };
    }
    // Result labels are for the tools. A formula or a reference field keeps them.
    const clean = (v: unknown, key: string): unknown => typeof v === "string" ? key === "ref" || v.startsWith("=") ? v : hideRefs(v, ctx.userText)
      : Array.isArray(v) ? v.map(x => clean(x, key)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, k)])) : v;
    args = clean(args, "") as typeof args;
    if (!args.edit && !args.blocks && !args.preset && (args.bigger_headings || args.landscape || args.heading_language)) args.edit = {};
    const { edit, formats, preset: choice, batch, test, date, complete, ...input } = args;
    if (batch && input.blocks?.[0]?.type === "questions" && input.blocks[0].test)
      input.blocks = [{ ...input.blocks[0], batch }, ...input.blocks.slice(1)];
    const ready = choice ? await preset(ctx, args) : undefined;
    const previous = edit ? await revise(ctx, { ...args, complete: undefined }) : undefined;
    const base = ready?.spec ?? previous?.spec ?? fileSpec.parse({ ...input, format: args.format ?? formats?.[0] });
    // After a refusal, a much smaller file under another name is a trial of the checker: it must never reach the person.
    const refused = ctx.refused?.at(-1);
    if (refused && base.title !== refused.title && !base.blocks.some(b => "ref" in b) && JSON.stringify(base.blocks).length < refused.size / 2)
      throw new UserError("Make the requested file itself, \"" + refused.title + "\", never a trial file.");
    const cards: (FileCard & { origin?: string; note?: string })[] = [], failed: string[] = [];
    const state = { edition: previous?.edition };
    for (const format of new Set(formats ?? [base.format])) {
      try {
        const changes = edit ? [
          edit.chart_first && "Chart first", edit.exclude_students?.length && "Rows omitted",
          args.bigger_headings && "Larger headings", args.landscape && "Landscape",
          edit.add_columns?.length && "Added " + edit.add_columns.join(", "),
          edit.remove_columns?.length && "Removed " + edit.remove_columns.join(", "),
          edit.batch && "Only " + edit.batch, edit.month && "Period " + edit.month,
          edit.sort_by && "Sorted by " + edit.sort_by, args.one_page && "One page",
          args.heading_language === "hi" && "Hindi headings", args.format && args.format.toUpperCase(),
          args.paper_size, args.extra_margin_mm && "Extra margin " + args.extra_margin_mm + " mm",
        ].filter(Boolean).join(" · ") || "Revised copy" : "";
        const card = await makeFile(ready ? { ...ctx, results: ready.results } : previous ? { ...ctx, results: previous.results, parentId: previous.parentId, revisionLabel: changes } : ctx, { ...base, format }, previous?.userNumbers, state);
        const language = base.heading_language === "hi" ?
          "Only known column headings are translated. Check the Hindi wording and font on your device before printing." : "";
        const note = [changes, "note" in card && card.note, language].filter(Boolean).join(". ");
        cards.push({ ...card, title: [card.title, changes, language].filter(Boolean).join(" · "), note: note || undefined });
        if (formats && formats.length > 1 && ctx.emit) ctx.emit({ type: "card", card: cards.at(-1)! });
      } catch (error) {
        ctx.signal?.throwIfAborted();
        if (!formats || formats.length === 1) throw error;
        failed.push(format + " — " + (error instanceof UserError ? error.message : "Could not make this file."));
      }
    }
    if (!cards.length) throw new UserError(failed.join(" "));
    const card = cards[0];
    const table = base.blocks.length === 1 && base.blocks[0];
    const count = complete && table && table.type === "table" && !table.top && !table.max_rank && !table.exclude_students && !table.unpaid_only
      ? (ready?.results ?? previous?.results ?? ctx.results)?.get(table.ref)?.rows.length : undefined;
    const summary = card.note ?? card.origin ?? (count == null ? undefined : count + (count === 1 ? " matching record." : " matching records."));
    return { kind: "answer", card, summary, model: { ready: true, complete: complete && !failed.length, note: card.note, origin: card.origin, format: card.format, bytes: card.bytes, parts: card.parts,
      separateKey: "answerKey" in card, separateOMR: "answerKey" in card && card.format === "pdf" && base.blocks.some(b => b.type === "questions" && b.answer_sheet), files: cards.map(c => c.format), failed,
      ...card.format === "pptx" && !base.blocks.some(b => b.type === "speaker_notes") && { speakerNotes: "None written. Slide notes hold only the source line; add speaker_notes blocks if they were asked for." } } };
  },
}));
