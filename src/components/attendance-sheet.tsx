"use client";

import { useActionState, useState } from "react";
import { saveAttendanceAction } from "@/actions/attendance";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, FormMessage } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AttendanceCode } from "@/lib/attendance-rules";

type Status = AttendanceCode;
type Row = { studentId: string; name: string; phone: string; status: Status };

// One tap cycles the three everyday states; a small menu on a marked row switches it to leave or medical.
const NEXT: Record<Status, Status> = { present: "absent", absent: "late", late: "present", leave: "present", medical: "present" };
const LABEL: Record<Status, string> = { present: "Present", absent: "Absent", late: "Late", leave: "Leave", medical: "Medical" };
const MARKED: Status[] = ["absent", "late", "leave", "medical"];
const TONE: Record<Status, string> = {
  present: "bg-ok-tint text-ok ring-ok/25",
  absent: "bg-bad-tint text-bad ring-bad/30",
  late: "bg-warn-tint text-warn ring-warn/30",
  leave: "bg-brand-tint text-brand ring-brand/25",
  medical: "bg-brand-tint text-brand ring-brand/25",
};
const init: ActionState = {};

/**
 * Mobile-first attendance sheet. Everyone starts present; one tap on a row cycles present, absent, late and back.
 * The summary bar with the Save button sticks to the bottom of the screen so the thumb never has to scroll to it.
 */
export function AttendanceSheet({ batchId, date, rows, saved, occurrenceId }: { batchId: string; date: string; rows: Row[]; saved: boolean; occurrenceId?: string | null }) {
  const [status, setStatus] = useState<Record<string, Status>>(() => Object.fromEntries(rows.map((r) => [r.studentId, r.status])));
  const [state, action, pending] = useActionState(saveAttendanceAction, init);
  const count = (s: Status) => rows.filter((r) => status[r.studentId] === s).length;
  const cycle = (id: string) => setStatus((p) => ({ ...p, [id]: NEXT[p[id]] }));
  return (
    <form {...keepForm(action)}>
      <input type="hidden" name="batchId" value={batchId} />
      <input type="hidden" name="date" value={date} />
      {occurrenceId && <input type="hidden" name="occurrenceId" value={occurrenceId} />}
      {rows.map((r) => status[r.studentId] !== "present" && <input key={r.studentId} type="hidden" name={status[r.studentId]} value={r.studentId} />)}

      <p className="mb-3 text-sm text-muted">
        Everyone starts as present. <strong className="text-foreground">Tap a name</strong> to mark absent, tap again for late, again to undo. Use the menu on a marked name for leave or medical.
        {saved && " This date was already saved; saving again replaces it."}
      </p>
      <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card" data-testid="roster">
        {rows.map((r, i) => {
          const st = status[r.studentId];
          return (
            <li key={r.studentId} className="flex items-center">
              <button
                type="button"
                onClick={() => cycle(r.studentId)}
                data-status={st}
                className={cn("flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left transition-colors active:bg-background", st !== "present" && "bg-background/60")}
              >
                <span className="tabular w-6 shrink-0 text-xs font-bold text-muted before:content-[attr(data-n)]" data-n={i + 1} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{r.name}</span>
                <span className={cn("inline-flex h-8 min-w-20 items-center justify-center rounded-full px-3 text-xs font-bold ring-1 ring-inset", TONE[st])}>{LABEL[st]}</span>
                <span className="sr-only">. Tap to change.</span>
              </button>
              {st !== "present" && (
                <select
                  aria-label={`Reason for ${r.name}`}
                  value={st}
                  onChange={(e) => setStatus((p) => ({ ...p, [r.studentId]: e.target.value as Status }))}
                  className="mr-3 h-9 shrink-0 rounded-lg border border-line bg-surface px-2 text-xs font-semibold"
                >
                  {MARKED.map((c) => (
                    <option key={c} value={c}>
                      {LABEL[c]}
                    </option>
                  ))}
                </select>
              )}
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-0 z-20 -mx-4 mt-4 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border" data-testid="attendance-bar">
        <FormMessage state={state} />
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 basis-full text-sm font-semibold sm:basis-0 sm:flex-1" aria-live="polite" data-testid="attendance-summary">
            <span className="text-ok">{count("present")} present</span> <span className="text-muted">·</span> <span className="text-bad">{count("absent")} absent</span> <span className="text-muted">·</span> <span className="text-warn">{count("late")} late</span>
            {count("leave") + count("medical") > 0 && (
              <>
                {" "}
                <span className="text-muted">·</span> <span className="text-brand">{count("leave")} leave</span> <span className="text-muted">·</span> <span className="text-brand">{count("medical")} medical</span>
              </>
            )}
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setStatus(Object.fromEntries(rows.map((r) => [r.studentId, "present" as Status])))}>
            All present
          </Button>
          <Button type="submit" size="lg" loading={pending} className="ml-auto flex-1 sm:flex-none">
            {pending ? "Saving..." : "Save attendance"}
          </Button>
        </div>
      </div>
    </form>
  );
}
