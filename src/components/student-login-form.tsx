"use client";

import { useActionState } from "react";
import { issueStudentLoginAction, resetStudentPasswordAction } from "@/actions/student-login";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Field, FormMessage, Input } from "@/components/ui";

const init: ActionState = {};

/** One form for both cases: issue a login, or set a new password for the existing one. */
export function StudentLoginForm({ studentId, hasLogin }: { studentId: string; hasLogin: boolean }) {
  const [state, action, pending] = useActionState(hasLogin ? resetStudentPasswordAction : issueStudentLoginAction, init);
  return (
    <form {...keepForm(action)} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="studentId" value={studentId} />
      <div className="basis-full">
        <FormMessage state={state} />
      </div>
      <Field label={hasLogin ? "New password" : "First password"} hint="8+ characters. Share it privately.">
        <Input name="password" type="text" required minLength={8} autoComplete="off" />
      </Field>
      <Button type="submit" variant={hasLogin ? "secondary" : "primary"} disabled={pending}>
        {pending ? "Saving..." : hasLogin ? "Reset password" : "Create student login"}
      </Button>
    </form>
  );
}
