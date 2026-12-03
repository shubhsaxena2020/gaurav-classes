"use client";

import { useActionState, useEffect, useRef } from "react";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { fileLimit } from "@/components/file-limit";
import { Button, Card, Field, FormMessage, Input, Select, Textarea } from "@/components/ui";

const init: ActionState = {};

export type FieldSpec = {
  name: string;
  label: string;
  type?: "text" | "tel" | "email" | "url" | "date" | "textarea" | "select" | "checkbox" | "file";
  options?: { v: string; label: string }[];
  required?: boolean;
  max?: number;
  hint?: string;
  value?: string;
  wide?: boolean;
  placeholder?: string;
  accept?: string;
  /** Largest file in bytes (file fields). */
  maxBytes?: number;
};

/**
 * One small form for the R3 screens (contacts, remark, homework, win, document upload): the fields are described as data, the result is a toast on success and an
 * inline message on error, the fields stay as typed after an error and are cleared after a success. The submit button is busy while the action runs.
 */
export function SimpleForm({ title, action, fields, submit, hidden = {}, bare = false, testId }: { title?: string; action: (s: ActionState, fd: FormData) => Promise<ActionState>; fields: FieldSpec[]; submit: string; hidden?: Record<string, string>; bare?: boolean; testId?: string }) {
  const [state, run, pending] = useActionState(action, init);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) form.current?.reset();
  }, [state]);
  const body = (
    <form ref={form} {...keepForm(run)} className="grid gap-3 sm:grid-cols-2" data-testid={testId} encType={fields.some((f) => f.type === "file") ? "multipart/form-data" : undefined}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {fields.map((f) => {
        const span = f.wide || f.type === "textarea" || f.type === "checkbox" ? "sm:col-span-2" : undefined;
        if (f.type === "checkbox")
          return (
            <label key={f.name} className={`flex items-start gap-2 text-sm ${span}`}>
              <input type="checkbox" name={f.name} defaultChecked={f.value === "on"} className="mt-0.5 size-4 accent-[var(--brand)]" /> <span>{f.label}{f.hint && <span className="block text-xs text-muted">{f.hint}</span>}</span>
            </label>
          );
        return (
          <Field key={f.name} label={f.label} className={span} hint={f.hint} error={state.fieldErrors?.[f.name]}>
            {f.type === "textarea" ? (
              <Textarea name={f.name} required={f.required} maxLength={f.max} defaultValue={f.value} rows={3} placeholder={f.placeholder} />
            ) : f.type === "select" ? (
              <Select name={f.name} required={f.required} defaultValue={f.value}>
                {f.options?.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : f.type === "file" ? (
              <Input name={f.name} type="file" required={f.required} accept={f.accept} onChange={f.maxBytes ? fileLimit(f.maxBytes, `Choose a file under ${Math.round(f.maxBytes / 1024 / 1024)} MB.`) : undefined} className="h-auto py-2" />
            ) : (
              <Input name={f.name} type={f.type ?? "text"} required={f.required} maxLength={f.max} defaultValue={f.value} placeholder={f.placeholder} />
            )}
          </Field>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" loading={pending}>{submit}</Button>
      </div>
      <div className="sm:col-span-2 empty:hidden">
        <FormMessage state={state} />
      </div>
    </form>
  );
  if (bare) return body;
  return (
    <Card className="p-5">
      {title && <h2 className="mb-3 text-base font-bold">{title}</h2>}
      {body}
    </Card>
  );
}
