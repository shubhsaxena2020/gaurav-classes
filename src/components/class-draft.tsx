"use client";

import { useActionState, useState } from "react";
import { draftLesson } from "@/actions/guided";
import { Button, FormMessage, Panel } from "@/components/ui";

export function ClassDraft({ id }: { id: string }) {
  const [text, setText] = useState("");
  const [state, run, busy] = useActionState(async () => {
    try {
      const result = await draftLesson(id);
      if (result.text) setText(result.text);
      return { error: result.error };
    } catch {
      return { error: "Connection lost. The board and chat are unchanged." };
    }
  }, { error: undefined });
  return <Panel title="After class">
    <p className="mb-3 text-sm text-muted">Use typed board notes and chat to draft a recap and five questions. Check the working before sharing.</p>
    <FormMessage state={state}/>
    {text ? <label className="block text-sm font-bold">Teacher draft · copy before leaving
      <textarea className="mt-2 w-full rounded-xl border border-line bg-background p-4 font-normal leading-relaxed" rows={15} value={text} onChange={e => setText(e.target.value)}/>
    </label> : <form action={run}><Button loading={busy}>Draft class recap</Button></form>}
  </Panel>;
}
