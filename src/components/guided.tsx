"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, BookOpenCheck, CalendarClock, Check, ClipboardList, IndianRupee, MessageCircleQuestion, NotebookPen, PackageOpen, TrendingDown } from "lucide-react";
import { askStudy, decideCard } from "@/actions/guided";
import { Button, FormMessage } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import type { PendingCard } from "@/server/ai/agent/pending";
import type { StudyReply } from "@/server/ai/agent/study";
import type { PreviewLines } from "@/server/ai/agent/tools";

export function Sheet({ preview }: { preview: PreviewLines }) {
  return <div className="divide-y divide-line">
    {preview.lines.map((l,i) => <div className="py-3 text-sm" key={i}>
      <p className="font-bold">{l.label}</p>
      {preview.title === "Practice set" ? <details className="mt-1"><summary className="cursor-pointer text-brand">Check working</summary>{l.value}</details>
        : <p className="mt-1 whitespace-pre-line text-muted">{l.value}</p>}
    </div>)}
  </div>;
}

function Review({ card }: { card: PendingCard }) {
  const router = useRouter();
  const ask = card.tool === "ask_teacher", doubt = card.tool === "answer_doubt";
  const study = card.tool === "save_study";
  const icons: Record<string, typeof NotebookPen> = { Cover: CalendarClock, Fees: IndianRupee, Attendance: TrendingDown, Stock: PackageOpen, Doubt: MessageCircleQuestion, Admission: ClipboardList };
  const Icon = study ? NotebookPen : icons[card.preview.lines[0].label] ?? NotebookPen;
  const [state, action, pending] = useActionState(async (_: ActionState, fd: FormData) => {
    try {
      const result = await decideCard(card.actionId, fd.get("choice") === "dismiss");
      if (result.ok && study) router.refresh();
      return result;
    } catch {
      return { error: "Connection lost. Reconnect and confirm again to check the result." };
    }
  }, {} as ActionState);
  return <article className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4 shadow-card [overflow-wrap:anywhere] sm:p-5">
    {!ask && <><div className="flex items-center gap-2 text-xs font-bold text-brand"><Icon size={16}/>{study ? "Private draft" : card.preview.lines[0].label}</div>
    <h3 className="mt-2 text-xl font-bold">{card.preview.title}</h3>
    {study || doubt ? <Sheet preview={card.preview}/> : <>
      <p className="mt-1 text-[13px] font-semibold text-muted">To {card.preview.lines[1].value}</p>
      <blockquote className="my-4 flex-1 text-sm leading-relaxed">{card.preview.lines[0].value}</blockquote>
    </>}</>}
    {state.ok ? <p role="status" className="flex items-center gap-2 text-sm font-bold text-ok"><Check size={16}/>{state.message}</p> :
      <form action={action} className="mt-auto space-y-2">
        <FormMessage state={state}/>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button variant={study || ask || doubt ? "primary" : "secondary"} className={study || ask || doubt ? "" : "text-brand"} loading={pending} name="choice" value="confirm">{ask ? "Ask Gaurav Sir" : doubt ? "Mark answered" : "Confirm"}</Button>
          <Button disabled={pending} variant="ghost" name="choice" value="dismiss">Dismiss</Button>
        </div>
      </form>}
  </article>;
}

export function Queue({ cards }: { cards: PendingCard[] }) {
  const [filter, setFilter] = useState("All");
  const tabs = ["All", ...new Set(cards.map(c => c.preview.lines[0].label))];
  const visible = (label: string) => cards.filter(c => label === "All" || c.preview.lines[0].label === label);
  return <>
    <div className="mb-5 flex flex-wrap gap-2">{tabs.map(t =>
      <Button key={t} size="sm" variant={filter === t ? "primary" : "secondary"} aria-pressed={filter === t} onClick={() => setFilter(t)}>{t} · {visible(t).length}</Button>)}</div>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{cards.map(c => <div className={filter === "All" || c.preview.lines[0].label === filter ? "contents" : "hidden"} key={c.actionId}><Review card={c}/></div>)}</div>
  </>;
}

export function StudyChat({ parent }: { parent: boolean }) {
  const [text, setText] = useState("");
  const prompts = parent ? ["How is my child doing?", "Attendance", "Fees", "Homework"] :
    ["Explain 20% of 450", "My weak topics", "Make a study plan", "Ratio practice", "My classes", "My fees"];
  const [history, action, pending] = useActionState(async (previous: (StudyReply & { question: string })[], fd: FormData) => {
    const question = String(fd.get("question")).trim();
    const reply = await askStudy(question).catch(() => ({ text: "", warning: "Connection lost. Your question is still here." }));
    if (!reply.warning) setText("");
    return [{ question, ...reply }, ...previous].slice(0, 8);
  }, []);
  return <section className="min-w-0 space-y-4">
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-6">
      <div className="flex items-center gap-3"><BookOpenCheck className="text-brand"/><h2 className="text-lg font-bold">{parent ? "What would you like to check?" : "Where did you get stuck?"}</h2></div>
      <form action={action} className="my-4 flex items-end gap-2 rounded-xl border border-line bg-background p-2 focus-within:border-brand">
        <textarea className="min-w-0 flex-1 resize-none bg-transparent p-2 outline-none" rows={2} name="question" aria-label="Your question" required maxLength={700} value={text} disabled={pending}
          placeholder="Ask in English, Hindi or Hinglish" onChange={e => setText(e.target.value)}/>
        <Button loading={pending} disabled={!text.trim()} aria-label="Ask">Ask <ArrowUp size={16} aria-hidden/></Button>
      </form>
      <p className="mb-2 text-sm text-muted">Choose a question to edit, then press Ask.</p>
      <div className={`grid grid-cols-2 gap-2 ${parent ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>{prompts.map(q => <Button key={q} variant="secondary" size="sm" className="h-auto min-h-10 whitespace-normal px-2 py-2" disabled={pending} onClick={() => setText(q)}>{q}</Button>)}</div>
    </div>
    <div aria-live="polite" className="space-y-5 [overflow-wrap:anywhere]">
      {pending && <p className="text-sm text-muted">Checking your question…</p>}
      {history.map(({ question, text, warning, card }, i) => <div className="space-y-3" key={card?.actionId ?? history.length - i}>
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-brand-tint px-4 py-3 text-sm font-semibold">{question}</p>
        {warning && <FormMessage state={{ error: warning }}/>}
        {text && <p className="whitespace-pre-line rounded-2xl rounded-tl-sm border border-line bg-surface p-4 leading-relaxed">{text}</p>}
        {card && <Review card={card}/>}
      </div>)}
    </div>
  </section>;
}
