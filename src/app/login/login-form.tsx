"use client";

import { useActionState, useRef } from "react";
import { loginAction } from "@/actions/session";
import type { ActionState } from "@/lib/action";
import { Button, Field, FormMessage, Input } from "@/components/ui";

const init: ActionState = {};

export function LoginForm({
  next,
  labels,
  demo,
}: {
  next: string;
  labels: { identifier: string; password: string; submit: string; submitting: string };
  demo: { accounts: { role: string; phone: string }[]; password: string; note: string } | null;
}) {
  const [state, action, pending] = useActionState(loginAction, init);
  const idRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <form action={action} className="mt-8 space-y-4">
        <input type="hidden" name="next" value={next} />
        <FormMessage state={state} />
        <Field label={labels.identifier}>
          <Input ref={idRef} name="identifier" key={state.fields?.identifier ?? ""} defaultValue={state.fields?.identifier} autoComplete="username" required autoFocus inputMode="email" className="h-11" />
        </Field>
        <Field label={labels.password}>
          <Input ref={pwRef} name="password" type="password" autoComplete="current-password" required className="h-11" />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          {pending ? labels.submitting : labels.submit}
        </Button>
      </form>

      {demo && (
        <div className="mt-8 rounded-2xl border border-accent/40 bg-accent-tint p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-warn">{demo.note}</p>
          <p className="mt-1 text-xs text-muted">
            Tap an account to fill the form. Shared password: <span className="font-mono font-semibold text-foreground">{demo.password}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {demo.accounts.map((a) => (
              <button
                key={a.phone}
                type="button"
                onClick={() => {
                  if (idRef.current) idRef.current.value = a.phone;
                  if (pwRef.current) pwRef.current.value = demo.password;
                }}
                className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold hover:border-brand hover:text-brand"
              >
                {a.role}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
