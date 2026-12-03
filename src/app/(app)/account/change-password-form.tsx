"use client";

import { useActionState, useEffect, useRef } from "react";
import { changePasswordAction } from "@/actions/account";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Card, Field, FormMessage, Input } from "@/components/ui";

const init: ActionState = {};

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, init);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return (
    <Card className="max-w-md p-6">
      <h2 className="text-base font-bold">Change password</h2>
      <p className="mt-1 text-sm text-muted">Other devices are signed out when you change it.</p>
      <form ref={ref} {...keepForm(action)} className="mt-4 space-y-3">
        <FormMessage state={state} />
        <Field label="Current password">
          <Input name="current" type="password" required autoComplete="current-password" />
        </Field>
        <Field label="New password" hint="At least 8 characters.">
          <Input name="next" type="password" required minLength={8} autoComplete="new-password" />
        </Field>
        <Field label="New password again">
          <Input name="confirm" type="password" required minLength={8} autoComplete="new-password" />
        </Field>
        <Button type="submit" loading={pending}>
          {pending ? "Changing..." : "Change password"}
        </Button>
      </form>
    </Card>
  );
}
