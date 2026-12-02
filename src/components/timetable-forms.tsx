"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { addSlotAction } from "@/actions/attendance";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Card, Field, FormMessage, Input, Select } from "@/components/ui";

const init: ActionState = {};
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function AddSlotForm({ batches }: { batches: { id: string; label: string; teachers: { id: string; name: string }[] }[] }) {
  const [state, action, pending] = useActionState(addSlotAction, init);
  const [batchId, setBatchId] = useState(batches[0]?.id ?? "");
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.querySelectorAll<HTMLInputElement>("input[name=room], input[name=subject]").forEach((i) => (i.value = ""));
  }, [state]);
  const teachers = batches.find((b) => b.id === batchId)?.teachers ?? [];
  return (
    <Card className="mb-6 p-5">
      <h2 className="mb-3 text-base font-bold">Add a weekly class</h2>
      <form ref={ref} {...keepForm(action)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Batch" error={state.fieldErrors?.batchId} className="sm:col-span-2">
          <Select name="batchId" value={batchId} onChange={(e) => setBatchId(e.target.value)} required>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Day">
          <Select name="weekday" defaultValue="1">
            {DAYS.map((d, i) => (
              <option key={d} value={i + 1}>
                {d}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Teacher">
          <Select name="teacherId" defaultValue="">
            <option value="">No teacher</option>
            {teachers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Starts" error={state.fieldErrors?.start}>
          <Input name="start" type="time" required defaultValue="16:00" />
        </Field>
        <Field label="Ends" error={state.fieldErrors?.end}>
          <Input name="end" type="time" required defaultValue="17:00" />
        </Field>
        <Field label="Room (optional)">
          <Input name="room" maxLength={40} placeholder="e.g. Room A" />
        </Field>
        <Field label="Subject (optional)">
          <Input name="subject" maxLength={60} placeholder="e.g. Maths" />
        </Field>
        <div className="flex flex-col justify-end gap-2 sm:col-span-2 lg:col-span-4">
          <FormMessage state={state} />
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Checking..." : "Add class"}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
