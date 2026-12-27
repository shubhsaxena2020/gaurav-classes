"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { cancelClassAction, extraClassAction, moveClassAction, revertChangeAction, roomClassAction, substituteClassAction } from "@/actions/schedule";
import type { ActionState } from "@/lib/action";
import { SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { keepForm } from "@/components/keep-form";
import { Button, Field, FormMessage, Input, Select, useResultToast } from "@/components/ui";

const init: ActionState = {};

function useScheduleForm(save: typeof extraClassAction) {
  const [state, action, pending] = useActionState(save, init);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.closest("dialog")?.close();
  }, [state]);
  return { state, form: { ref, ...keepForm(action) }, pending };
}

function ReasonField({ required = true }: { required?: boolean }) {
  return (
    <Field label={required ? "Reason" : "Reason (optional)"}>
      <Select name="reasonCode" defaultValue="" required={required}>
        <option value="" disabled={required}>
          {required ? "Choose a reason" : "No reason"}
        </option>
        {Object.entries(SCHEDULE_REASONS).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export type ChangeableClass = {
  id: string;
  date: string;
  /** Today in India: the earliest day a class can move to. */
  today: string;
  startHm: string;
  endHm: string;
  room: string;
  teacherId: string | null;
  /** Teachers of the class's branch who could cover it (admins only). */
  teachers: { id: string; name: string }[];
};

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wide text-muted">{title}</h4>
      {children}
    </div>
  );
}

function CancelForm({ id }: { id: string }) {
  const { state, form, pending } = useScheduleForm(cancelClassAction);
  return (
    <form {...form} className="grid gap-2">
      <input type="hidden" name="occurrenceId" value={id} />
      <ReasonField />
      <Field label="Note for staff (optional)">
        <Input name="note" maxLength={200} />
      </Field>
      <FormMessage state={state} />
      <div>
        <Button type="submit" variant="danger" size="sm" loading={pending}>
          {pending ? "Cancelling..." : "Cancel this class"}
        </Button>
      </div>
    </form>
  );
}

function MoveForm({ c }: { c: ChangeableClass }) {
  const { state, form, pending } = useScheduleForm(moveClassAction);
  return (
    <form {...form} className="grid gap-2 sm:grid-cols-2">
      <input type="hidden" name="occurrenceId" value={c.id} />
      <Field label="New date">
        <Input name="moveDate" type="date" required defaultValue={c.date} min={c.today} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Starts">
          <Input name="moveStart" type="time" required defaultValue={c.startHm} />
        </Field>
        <Field label="Ends">
          <Input name="moveEnd" type="time" required defaultValue={c.endHm} />
        </Field>
      </div>
      <Field label="Room (blank keeps it)">
        <Input name="moveRoom" maxLength={40} placeholder={c.room || "Room"} />
      </Field>
      <ReasonField />
      <div className="sm:col-span-2">
        <FormMessage state={state} />
        <Button type="submit" size="sm" loading={pending}>
          {pending ? "Checking..." : "Move class"}
        </Button>
      </div>
    </form>
  );
}

function RoomForm({ c }: { c: ChangeableClass }) {
  const { state, form, pending } = useScheduleForm(roomClassAction);
  return (
    <form {...form} className="grid gap-2">
      <input type="hidden" name="occurrenceId" value={c.id} />
      <Field label="New room">
        <Input name="newRoom" required maxLength={40} placeholder={c.room || "Room"} />
      </Field>
      <ReasonField required={false} />
      <FormMessage state={state} />
      <div>
        <Button type="submit" size="sm" loading={pending}>
          {pending ? "Checking..." : "Change room"}
        </Button>
      </div>
    </form>
  );
}

function SubstituteForm({ c }: { c: ChangeableClass }) {
  const { state, form, pending } = useScheduleForm(substituteClassAction);
  const options = c.teachers.filter((t) => t.id !== c.teacherId);
  if (!options.length) return <p className="text-sm text-muted">No other teacher is available.</p>;
  return (
    <form {...form} className="grid gap-2">
      <input type="hidden" name="occurrenceId" value={c.id} />
      <Field label="Covering teacher">
        <Select name="coverTeacherId" required defaultValue="">
          <option value="" disabled>
            Choose a teacher
          </option>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <ReasonField />
      <FormMessage state={state} />
      <div>
        <Button type="submit" size="sm" loading={pending}>
          {pending ? "Checking..." : "Set substitute"}
        </Button>
      </div>
    </form>
  );
}

/** The "Change" drawer of one upcoming class: cancel, move, room, and (admins) substitute teacher. */
export function ClassActions({ c, canSubstitute }: { c: ChangeableClass; canSubstitute: boolean }) {
  return (
    <div className="mt-2 grid gap-3 lg:grid-cols-2">
      <Panel title="Cancel">
        <CancelForm id={c.id} />
      </Panel>
      <Panel title="Move to another day or time">
        <MoveForm c={c} />
      </Panel>
      <Panel title="Change room">
        <RoomForm c={c} />
      </Panel>
      {canSubstitute && (
        <Panel title="Substitute teacher">
          <SubstituteForm c={c} />
        </Panel>
      )}
    </div>
  );
}

export function ExtraClassForm({ batches, today, initial }: { initial?: { date: string; start: string; end: string; batch: string; teacher: string; room: string }; batches: { id: string; label: string; teachers: { id: string; name: string }[] }[]; today: string }) {
  const { state, form, pending } = useScheduleForm(extraClassAction);
  const [batch, setBatch] = useState(initial?.batch || (batches.length === 1 ? batches[0].id : ""));
  const teachers = batches.find(b => b.id === batch)?.teachers ?? [];
  return (
    <form {...form} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Batch" className="sm:col-span-2">
        <Select name="extraBatchId" required value={batch} onChange={e => setBatch(e.target.value)}>
          <option value="" disabled>
            Choose a batch
          </option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Date">
        <Input name="extraDate" type="date" required defaultValue={initial?.date ?? today} min={today} />
      </Field>
      <Field label="Teacher (optional)">
        <Select key={batch} name="extraTeacherId" defaultValue={teachers.find(t => t.id === initial?.teacher)?.id ?? ""}>
          <option value="">No teacher</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Starts">
        <Input name="extraStart" type="time" required defaultValue={initial?.start ?? "16:00"} />
      </Field>
      <Field label="Ends">
        <Input name="extraEnd" type="time" required defaultValue={initial?.end ?? "17:00"} />
      </Field>
      <Field label="Room (optional)">
        <Input name="extraRoom" defaultValue={initial?.room} maxLength={40} />
      </Field>
      <Field label="Subject (optional)">
        <Input name="extraSubject" maxLength={60} placeholder="e.g. Doubt class" />
      </Field>
      <Field label="Attendance percentage">
        <Select name="extraCounts" defaultValue="1">
          <option value="1">Counts toward attendance %</option>
          <option value="0">Does not count (sheet still kept)</option>
        </Select>
      </Field>
      <div className="sm:col-span-2 lg:col-span-4">
        <FormMessage state={state} />
        <Button type="submit" loading={pending}>
          {pending ? "Checking..." : "Add extra class"}
        </Button>
      </div>
    </form>
  );
}

export function RevertButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState(revertChangeAction, init);
  useResultToast(state, true);
  return (
    <form {...keepForm(action)} className="flex flex-col items-end gap-1">
      <input type="hidden" name="exceptionId" value={id} />
      <Button type="submit" variant="secondary" size="sm" loading={pending}>
        {pending ? "Undoing..." : "Undo"}
      </Button>
      {state.error && (
        <p role="alert" className="max-w-xs text-right text-xs font-medium text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}
