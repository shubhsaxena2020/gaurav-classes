"use client";

import { useActionState } from "react";
import Link from "@/components/ui/link";
import { resetPasswordAction, saveBranchAction, saveStaffAction } from "@/actions/admin";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Card, Field, FormMessage, Input, Select, buttonClass } from "@/components/ui";

const init: ActionState = {};

export function BranchForm({ branch }: { branch?: { id: string; name: string; code: string; address: string; phone: string; receiptPrefix: string; upiVpa: string; upiName: string } }) {
  const [state, action, pending] = useActionState(saveBranchAction, init);
  const fe = state.fieldErrors ?? {};
  return (
    <Card className="max-w-2xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        {branch && <input type="hidden" name="id" value={branch.id} />}
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Branch name" error={fe.name} className="sm:col-span-2">
            <Input name="name" defaultValue={branch?.name} required maxLength={80} />
          </Field>
          <Field label="Code" error={fe.code} hint="2-6 letters, e.g. GN">
            <Input name="code" defaultValue={branch?.code} required maxLength={6} className="uppercase" />
          </Field>
        </div>
        <Field label="Address" error={fe.address}>
          <Input name="address" defaultValue={branch?.address} maxLength={300} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" error={fe.phone}>
            <Input name="phone" defaultValue={branch?.phone} inputMode="tel" maxLength={20} />
          </Field>
          <Field label="Receipt prefix" error={fe.receiptPrefix} hint="Used for per-branch receipt numbers">
            <Input name="receiptPrefix" defaultValue={branch?.receiptPrefix} maxLength={8} className="uppercase" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="UPI ID for fee payments" error={fe.upiVpa} hint="e.g. gauravclasses@okaxis. Used on receipts and the collect screen.">
            <Input name="upiVpa" defaultValue={branch?.upiVpa} maxLength={80} autoCapitalize="none" spellCheck={false} />
          </Field>
          <Field label="Name shown in the UPI app" error={fe.upiName}>
            <Input name="upiName" defaultValue={branch?.upiName} maxLength={80} />
          </Field>
        </div>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" loading={pending}>
            {pending ? "Saving..." : branch ? "Save changes" : "Create branch"}
          </Button>
          <Link href="/branches" className={buttonClass("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

export function StaffForm({
  member,
  branches,
  canPickAdmin,
}: {
  member?: { id: string; name: string; role: "branch_admin" | "teacher"; phone: string; email: string | null; branchIds: string[] };
  branches: { id: string; name: string }[];
  canPickAdmin: boolean;
}) {
  const [state, action, pending] = useActionState(saveStaffAction, init);
  const fe = state.fieldErrors ?? {};
  return (
    <Card className="max-w-2xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        {member && <input type="hidden" name="id" value={member.id} />}
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" error={fe.name}>
            <Input name="name" defaultValue={member?.name} required maxLength={80} autoComplete="off" />
          </Field>
          <Field label="Role" error={fe.role}>
            <Select name="role" defaultValue={member?.role ?? "teacher"}>
              <option value="teacher">Teacher</option>
              {canPickAdmin && <option value="branch_admin">Branch admin</option>}
            </Select>
          </Field>
          <Field label="Mobile number" error={fe.phone} hint="Used to sign in">
            <Input name="phone" defaultValue={member?.phone} inputMode="tel" required autoComplete="off" />
          </Field>
          <Field label="Email (optional)" error={fe.email}>
            <Input name="email" type="email" defaultValue={member?.email ?? ""} autoComplete="off" />
          </Field>
        </div>
        {!member && (
          <Field label="Temporary password" error={fe.password} hint="At least 8 characters. Share it privately.">
            <Input name="password" type="password" required minLength={8} autoComplete="new-password" />
          </Field>
        )}
        <fieldset>
          <legend className="mb-2 text-xs font-semibold text-foreground/80">Branches</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {branches.map((b) => (
              <label key={b.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-sm font-semibold has-[:checked]:border-brand has-[:checked]:bg-brand-tint">
                <input type="checkbox" name="branchIds" value={b.id} defaultChecked={member?.branchIds.includes(b.id)} className="size-4 accent-[var(--brand)]" />
                {b.name}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" loading={pending}>
            {pending ? "Saving..." : member ? "Save changes" : "Add staff member"}
          </Button>
          <Link href="/staff" className={buttonClass("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

export function PasswordResetForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, init);
  return (
    <Card className="max-w-2xl p-6">
      <h2 className="text-base font-bold">Reset password</h2>
      <p className="mt-1 text-sm text-muted">Sets a new password, clears any lockout and signs the person out everywhere.</p>
      <form {...keepForm(action)} className="mt-4 space-y-3">
        <input type="hidden" name="id" value={id} />
        <FormMessage state={state} />
        <Field label="New password">
          <Input name="password" type="password" required minLength={8} autoComplete="new-password" />
        </Field>
        <Button type="submit" variant="secondary" loading={pending}>
          {pending ? "Updating..." : "Update password"}
        </Button>
      </form>
    </Card>
  );
}
