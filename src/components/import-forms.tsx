"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { advanceImportAction, cancelImportAction, confirmImportAction, uploadImportAction } from "@/actions/imports";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Field, FormMessage, Input, Select } from "@/components/ui";

const init: ActionState = {};

export function UploadImportForm({ kinds, branches, maxMb }: { kinds: { value: string; label: string; maxRows: number }[]; branches: { id: string; name: string }[]; maxMb: number }) {
  const [state, action, pending] = useActionState(uploadImportAction, init);
  return (
    <form {...keepForm(action)} className="grid gap-3 sm:grid-cols-2" data-testid="upload-form">
      <Field label="What are you importing?">
        <Select name="kind" defaultValue={kinds[0].value} data-testid="import-kind">
          {kinds.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label} (up to {k.maxRows.toLocaleString("en-IN")} rows)
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Into which branch?" hint="Every row goes into this one branch.">
        <Select name="branchId" defaultValue={branches[0]?.id} data-testid="import-branch">
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="CSV file" hint={`.csv, up to ${maxMb} MB. Excel: File > Save As > CSV UTF-8.`} className="sm:col-span-2">
        <Input name="file" type="file" accept=".csv,text/csv" required data-testid="import-file" className="h-auto py-2" />
      </Field>
      <div className="grid gap-2 sm:col-span-2">
        <FormMessage state={state} />
        <div>
          <Button type="submit" disabled={pending} data-testid="upload-submit">
            {pending ? "Checking the file..." : "Upload and check"}
          </Button>
        </div>
        <p className="text-xs text-muted">Nothing is saved yet. You will see what would happen, row by row, and decide.</p>
      </div>
    </form>
  );
}

export function ConfirmImportForm({ id, count, bad, strict }: { id: string; count: number; bad: number; strict: boolean }) {
  const [state, action, pending] = useActionState(confirmImportAction, init);
  return (
    <form {...keepForm(action)} className="grid gap-2">
      <input type="hidden" name="id" value={id} />
      <FormMessage state={state} />
      {!state.ok && (
        <div>
          <Button type="submit" disabled={pending || count === 0 || (strict && bad > 0)} data-testid="confirm-import">
            {pending ? "Starting..." : bad > 0 ? `Import ${count.toLocaleString("en-IN")} good rows, skip ${bad.toLocaleString("en-IN")}` : `Import ${count.toLocaleString("en-IN")} rows`}
          </Button>
        </div>
      )}
    </form>
  );
}

export function CancelImportButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState(cancelImportAction, init);
  return (
    <form {...keepForm(action)} className="grid gap-2">
      <input type="hidden" name="id" value={id} />
      {state.error && <FormMessage state={state} />}
      <div>
        <Button type="submit" variant="secondary" disabled={pending} data-testid="cancel-import">
          {pending ? "Cancelling..." : "Cancel this import"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Drives a confirmed import from the browser: each call applies chunks for a few seconds on the server and answers with how many rows are left.
 * The job queue finishes the import anyway if this page is closed; this just makes progress visible and fast.
 */
export function ImportProgress({ id, remaining, toApply }: { id: string; remaining: number; toApply: number }) {
  const router = useRouter();
  const [left, setLeft] = useState(remaining);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    (async () => {
      let last = -1;
      let still = 0;
      while (alive.current) {
        const r = await advanceImportAction(id);
        if (!alive.current) return;
        if ("error" in r) {
          setError(r.error);
          return;
        }
        setLeft(r.remaining);
        if (r.status !== "running") {
          router.refresh();
          return;
        }
        // No movement means another worker (the queue) is on it: look again in a moment instead of hammering.
        still = r.remaining === last ? still + 1 : 0;
        last = r.remaining;
        await new Promise((res) => setTimeout(res, still > 0 ? 1500 : 200));
      }
    })();
    return () => {
      alive.current = false;
    };
  }, [id, router]);
  const done = Math.max(0, toApply - left);
  const pct = toApply ? Math.round((done / toApply) * 100) : 0;
  return (
    <div className="space-y-2" data-testid="import-progress">
      <div className="h-3 overflow-hidden rounded-full bg-background" role="progressbar" aria-valuemin={0} aria-valuemax={toApply} aria-valuenow={done} aria-label="Import progress">
        <div className="h-full bg-brand transition-all" style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
      <p className="text-sm text-muted" aria-live="polite">
        {done.toLocaleString("en-IN")} of {toApply.toLocaleString("en-IN")} rows done ({pct}%). You can leave this page: the import carries on and finishes by itself.
      </p>
      {error && (
        <p role="alert" className="text-sm font-medium text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
