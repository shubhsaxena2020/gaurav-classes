// What has really been written and checked, counted from saved drafts and files. The model's word is not used.
import type { OrderPart } from "./parts";
import type { TurnCard } from "./loop";

export type PaperWork = {
  /** The call that writes it, issued again as it stands to carry on. */
  args: string;
  title: string; asked: number; have: number; testId?: string;
  /** Section of each saved question, in the order of the draft. */
  sections?: { id: string; section: number }[];
  fixed?: { id: string; from: string; to: string }[];
  corrections: string[]; doubts: number[];
  /** Why the last attempt left it short, from what happened. */
  reason?: string;
  /** Attempts in a row that added nothing. Two and it is not tried again. */
  empty: number;
};

export const shortPapers = (papers: PaperWork[] = []) => papers.filter(p => p.have < p.asked && p.empty < 2);

/** The largest number of questions found in one saved draft or file. */
export function questionsHeld(papers: PaperWork[] = [], cards: TurnCard[] = []) {
  return Math.max(0, ...papers.map(p => p.have), ...cards.map(c =>
    c.type === "paper" ? c.questions.length : c.type === "file" ? c.questions ?? 0 : 0));
}

const shortfall = (held: number, asked: number, papers: PaperWork[]) => {
  const paper = papers.find(p => p.asked === asked && p.have < asked);
  return (paper ? paper.have : held) + " of " + asked + " questions are written and checked" + (paper?.reason ? ": " + paper.reason : ".");
};

/** A part with a count is done only when the count is there. Returns the parts this reopened. */
export function checkCounts(parts: OrderPart[] = [], papers: PaperWork[] = [], cards: TurnCard[] = []) {
  const held = questionsHeld(papers, cards);
  const reopened: OrderPart[] = [];
  for (const p of parts) {
    if (!p.questions) continue;
    if (held >= p.questions) { p.done = true; delete p.reason; continue; }
    if (p.done || p.reason) reopened.push(p);
    p.done = false;
    delete p.reason;
  }
  return reopened;
}

/** The reasons shown to the person for counted parts that are still short. */
export function explainShort(parts: OrderPart[] = [], papers: PaperWork[] = [], cards: TurnCard[] = []) {
  const held = questionsHeld(papers, cards);
  for (const p of parts) if (p.questions && held < p.questions) {
    p.done = false;
    p.reason = shortfall(held, p.questions, papers);
  }
}

/** The correction report, written by code from the checks that ran. */
export function paperReport(papers: PaperWork[] = []) {
  return papers.filter(p => p.have).map(p => [
    p.title + ": " + p.have + " of " + p.asked + " questions" + (p.have < p.asked ? " (" + (p.reason ?? "the rest were not written") + ")" : "") + ".",
    "Every saved answer was solved again without seeing the key.",
    p.corrections.length ? "Corrected: " + p.corrections.join("; ") + "." : "No key was changed.",
    p.doubts.length ? "Please check question" + (p.doubts.length > 1 ? "s " : " ") + p.doubts.join(", ") + " yourself: the check did not settle " + (p.doubts.length > 1 ? "them." : "it.") : "",
  ].filter(Boolean).join(" ")).join("\n");
}
