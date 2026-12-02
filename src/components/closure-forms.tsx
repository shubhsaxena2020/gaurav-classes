"use client";

import { useActionState } from "react";
import { applyBulkAction, publishClosureAction, revertBulkAction, revertClosureAction } from "@/actions/closures";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, FormMessage } from "@/components/ui";

const init: ActionState = {};

/** Hidden inputs for every value of the previewed request, so what is applied is exactly what was previewed. */
function Hidden({ values }: { values: Record<string, string> }) {
  return (
    <>
      {Object.entries(values).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
    </>
  );
}

export function PublishClosureForm({ values, count }: { values: Record<string, string>; count: number }) {
  const [state, action, pending] = useActionState(publishClosureAction, init);
  return (
    <form {...keepForm(action)} className="mt-4 grid gap-2">
      <Hidden values={values} />
      <FormMessage state={state} />
      {!state.ok && (
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "Publishing..." : count ? `Publish and cancel ${count} ${count === 1 ? "class" : "classes"}` : "Publish closure"}
          </Button>
        </div>
      )}
    </form>
  );
}

export function RevertClosureButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState(revertClosureAction, init);
  return (
    <form {...keepForm(action)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="closureId" value={id} />
      <Button type="submit" variant="secondary" size="sm" disabled={pending}>
        {pending ? "Undoing..." : "Undo closure"}
      </Button>
      {state.error && (
        <p role="alert" className="max-w-sm text-right text-xs font-medium text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function ApplyBulkForm({ values, count, clashing, digest }: { values: Record<string, string>; count: number; clashing: number; digest: string }) {
  const [state, action, pending] = useActionState(applyBulkAction, init);
  return (
    <form {...keepForm(action)} className="mt-4 grid gap-3">
      <Hidden values={{ ...values, expectedCount: String(count), expectedDigest: digest }} />
      {clashing > 0 && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="skipClashes" value="1" className="mt-1" />
          <span>
            {clashing} {clashing === 1 ? "class has" : "classes have"} a problem. Tick this to change only the other {count - clashing} and leave those {clashing} exactly as they are. Unticked, nothing is changed.
          </span>
        </label>
      )}
      <FormMessage state={state} />
      {!state.ok && (
        <div>
          <Button type="submit" disabled={pending || count === 0}>
            {pending ? "Applying..." : `Apply to ${count} ${count === 1 ? "class" : "classes"}`}
          </Button>
        </div>
      )}
    </form>
  );
}

export function RevertBulkButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState(revertBulkAction, init);
  return (
    <form {...keepForm(action)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="bulkId" value={id} />
      <Button type="submit" variant="secondary" size="sm" disabled={pending}>
        {pending ? "Undoing..." : "Undo all"}
      </Button>
      {state.error && (
        <p role="alert" className="max-w-sm text-right text-xs font-medium text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}
