"use client";

import { useActionState, useState } from "react";
import { siteAction, type SiteReply } from "@/actions/site-agent";
import { Button, FormMessage } from "@/components/ui";

export function SiteAgent() {
  const [question, setQuestion] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [course, setCourse] = useState("");
  const [editing, setEditing] = useState(false);
  const [reply, run, busy] = useActionState(async (prev: SiteReply, fd: FormData): Promise<SiteReply> => {
    const mode = fd.get("mode");
    try {
      if (mode === "edit") return {};
      if (mode === "confirm") {
        const result = await siteAction("confirm", prev.card?.actionId);
        if (result.sent) { setPhone(""); setName(""); setEditing(false); }
        return result;
      }
      if (mode === "review") return await siteAction("review", { name, phone, course });
      const result = await siteAction("ask", question);
      if (result.course) { setCourse(result.course); setEditing(true); }
      return result;
    } catch {
      return { ...prev, error: "Connection lost. Your details are still here." };
    }
  }, {});
  const field = "min-h-11 min-w-0 w-full rounded-xl border border-[var(--site-line,var(--line))] bg-transparent px-3 text-base";
  return <section aria-label="Admissions assistant" className="my-5 space-y-4 rounded-2xl border border-[var(--site-line,var(--line))] bg-[var(--site-paper,var(--surface))] p-5 text-[color:var(--site-ink,var(--foreground))] [overflow-wrap:anywhere] sm:p-6">
    <h2 className="text-xl font-bold">Ask about admissions</h2>
    {!reply.card && <form action={run} className="space-y-3">
      <label className="block text-sm">Which exam are you aiming for?
        <input className={field + " mt-2"} required minLength={2} maxLength={350} placeholder="I want to prepare for bank exams" value={question} onChange={e => setQuestion(e.target.value)}/>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button name="mode" value="ask" className="bg-[var(--site-accent,var(--brand))]" loading={busy}>Ask</Button>
        <Button type="button" variant="secondary" onClick={() => setEditing(!editing)}>{editing ? "Hide request" : "Start a request"}</Button>
      </div>
    </form>}
    <div aria-live="polite" className="space-y-2 text-sm">
      {reply.offline && <p>AI is offline. I’m using the centre’s published details.</p>}
      {reply.text && <p className="border-l-2 border-current pl-3 leading-relaxed">{reply.text}</p>}
      <FormMessage state={reply}/>
    </div>
    {editing && <form action={run} className="space-y-3 border-t border-line pt-4">
      {reply.card ? <>
        <h3 className="font-bold">Review admission request</h3>
        {reply.card.preview.lines.map(l => <p key={l.label}>{l.label} · <strong>{l.value}</strong></p>)}
        <div className="flex gap-2"><Button name="mode" value="confirm" loading={busy}>Confirm</Button><Button name="mode" value="edit" variant="secondary">Edit</Button></div>
      </> : <>
        <label className="block text-sm">Course<select className={field} value={course} required onChange={e => setCourse(e.target.value)}>
          <option value="">Choose an exam</option>{["SSC","Bank","Police","Railway","UPSSSC","Airforce","TGT","NDA"].map(v => <option key={v}>{v}</option>)}
        </select></label>
        <label className="block text-sm">Student name<input className={field} required autoComplete="name" minLength={2} maxLength={80} value={name} onChange={e => setName(e.target.value)}/></label>
        <label className="block text-sm">Contact mobile<input type="tel" autoComplete="tel" className={field} required maxLength={20} value={phone} onChange={e => setPhone(e.target.value)}/></label>
        <Button name="mode" value="review" loading={busy}>Review request</Button>
      </>}
    </form>}
  </section>;
}

export default SiteAgent;
