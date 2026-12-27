"use client";

import { useActionState, useState } from "react";
import { Button, Field, FormMessage, Input, Select } from "@/components/ui";

type Result = { error?: string };
export function NewClass({ action, batches, slot, subject }: {
  action: (state: Result, data: FormData) => Promise<Result>;
  batches: { id: string; name: string }[]; slot?: string; subject?: string;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const [source, setSource] = useState("board");
  const [time, setTime] = useState("");
  return <form action={submit} className="space-y-2.5 sm:space-y-4">
    <h2 className="text-xl font-bold">{slot ? "Today’s timetable class" : "New live class"}</h2>
    <input type="hidden" name="slot" value={slot ?? ""} />
    <Field label="Batch"><Select name="batchId">{batches.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</Select></Field>
    <Field label="Class title"><Input name="title" required minLength={2} maxLength={100} defaultValue={subject} /></Field>
    {!slot && <Field label="Start time (IST)" hint="Leave blank to start now."><Input type="datetime-local" name="time" value={time} onChange={e => setTime(e.target.value)} /></Field>}
    <Field label="Video source"><Select name="source" value={source} onChange={e => setSource(e.target.value)}>
      <option value="board">In-app board and camera</option><option value="youtube">YouTube Live</option><option value="meeting">Google Meet or Zoom</option>
    </Select></Field>
    {source !== "board" && <Field label={source === "youtube" ? "YouTube Live link or ID" : "Meeting link"}><Input required name="link" /></Field>}
    <FormMessage state={state} />
    <Button type="submit" loading={pending}>{time ? "Schedule class" : "Start live class"}</Button>
  </form>;
}
