"use client";

import { useOptimistic } from "react";
import { coverUnitAction, removeUnitAction, retargetUnitAction, uncoverUnitAction } from "@/actions/syllabus";
import { ActionForm, Button } from "@/components/ui";

export type UnitRowData = { id: string; title: string; targetDate: string; targetLabel: string; covered: boolean; coveredNote: string; overdue: boolean };

/**
 * One syllabus unit. Marking it covered (or not) flips the row at once with useOptimistic and settles when the server answers;
 * if the server refuses, the row snaps back and the toast says why. Nothing here is money.
 */
export function SyllabusUnitRow({ batchId, unit: u, classes }: { batchId: string; unit: UnitRowData; classes: { id: string; label: string }[] }) {
  const [covered, setCovered] = useOptimistic(u.covered);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3" data-testid="unit-row" data-covered={covered ? "1" : "0"}>
      <div className="min-w-0 flex-1 basis-56">
        <p className={`break-words text-sm font-bold transition-colors ${covered ? "text-muted line-through" : ""}`}>{u.title}</p>
        <p className="text-xs text-muted">
          Target {u.targetLabel}
          {u.covered && u.coveredNote ? ` · ${u.coveredNote}` : ""}
          {u.overdue && !covered ? " · overdue" : ""}
        </p>
      </div>
      {covered ? (
        <ActionForm action={uncoverUnitAction} success="Marked as not covered" onStart={() => setCovered(false)}>
          <input type="hidden" name="batchId" value={batchId} />
          <input type="hidden" name="id" value={u.id} />
          <Button type="submit" variant="ghost" size="sm">
            Undo
          </Button>
        </ActionForm>
      ) : (
        <ActionForm action={coverUnitAction} success="Marked as covered" onStart={() => setCovered(true)} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="batchId" value={batchId} />
          <input type="hidden" name="id" value={u.id} />
          <select name="occurrenceId" aria-label="Class it was taught in" className="h-9 rounded-lg border border-line bg-surface px-2 text-xs">
            <option value="">No class link</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm">
            Mark covered
          </Button>
        </ActionForm>
      )}
      <ActionForm action={retargetUnitAction} success="Target date saved" className="flex items-center gap-1">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="id" value={u.id} />
        <input name="targetDate" type="date" defaultValue={u.targetDate} aria-label={`New target date for ${u.title}`} className="h-9 rounded-lg border border-line bg-surface px-2 text-xs" />
        <Button type="submit" variant="ghost" size="sm">
          Move
        </Button>
      </ActionForm>
      <ActionForm action={removeUnitAction} success="Unit removed">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="id" value={u.id} />
        <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${u.title}`}>
          Remove
        </Button>
      </ActionForm>
    </div>
  );
}
