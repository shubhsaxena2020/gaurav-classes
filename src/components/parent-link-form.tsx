"use client";

import { useActionState } from "react";
import { linkParentAction } from "@/actions/parents";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Field, FormMessage, Input } from "@/components/ui";

const init: ActionState = {};

export function ParentLinkForm({ studentId }: { studentId: string }) {
  const [state, action, pending] = useActionState(linkParentAction, init);
  return (
    <form {...keepForm(action)} className="grid gap-3 sm:grid-cols-3">
      <input type="hidden" name="studentId" value={studentId} />
      <div className="sm:col-span-3">
        <FormMessage state={state} />
      </div>
      <Field label="Parent's name" hint="Only needed for a new login.">
        <Input name="name" maxLength={120} autoComplete="off" />
      </Field>
      <Field label="Parent's mobile number">
        <Input name="phone" required inputMode="numeric" autoComplete="off" />
      </Field>
      <Field label="First password" hint="Only needed for a new login. 8+ characters.">
        <Input name="password" type="text" autoComplete="off" />
      </Field>
      <div className="sm:col-span-3">
        <Button type="submit" variant="secondary" disabled={pending}>
          Link parent
        </Button>
      </div>
    </form>
  );
}
