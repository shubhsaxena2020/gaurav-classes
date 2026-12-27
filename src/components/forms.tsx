"use client";

import { useActionState } from "react";
import Link from "@/components/ui/link";
import { resetPasswordAction, saveCentreAction, saveStaffAction } from "@/actions/admin";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Card, Field, FormMessage, Input, Select, buttonClass } from "@/components/ui";

const init: ActionState = {};

export function CentreForm({ branch }: { branch: { id: string; name: string; code: string; address: string; phone: string; receiptPrefix: string; upiVpa: string; upiName: string; gstin: string } }) {
  const [state, action, pending] = useActionState(saveCentreAction, init);
  const fe = state.fieldErrors ?? {};
  return (
    <Card className="max-w-2xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        <input type="hidden" name="id" value={branch.id} />
        <input type="hidden" name="code" value={branch.code} />
        <FormMessage state={state} />
        <div className="grid gap-4">
          <Field label="Centre name" error={fe.name}>
            <Input name="name" defaultValue={branch.name} required maxLength={80} />
          </Field>
        </div>
        <Field label="GSTIN (optional)" error={fe.gstin} hint="Check rates with your accountant">
          <Input name="gstin" defaultValue={branch.gstin} placeholder="15-character GSTIN" maxLength={15} className="uppercase" spellCheck={false} />
        </Field>
        <Field label="Address" error={fe.address}>
          <Input name="address" defaultValue={branch.address} maxLength={300} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" error={fe.phone}>
            <Input name="phone" defaultValue={branch.phone} inputMode="tel" maxLength={20} />
          </Field>
          <Field label="Receipt prefix" error={fe.receiptPrefix} hint="Used in receipt numbers">
            <Input name="receiptPrefix" defaultValue={branch.receiptPrefix} maxLength={8} className="uppercase" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="UPI ID for fee payments" error={fe.upiVpa} hint="Used on receipts and the collect screen. Sample IDs cannot receive payments.">
            <Input name="upiVpa" defaultValue={branch.upiVpa} maxLength={80} autoCapitalize="none" spellCheck={false} />
          </Field>
          <Field label="Name shown in the UPI app" error={fe.upiName}>
            <Input name="upiName" defaultValue={branch.upiName} maxLength={80} />
          </Field>
        </div>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" loading={pending}>
            {pending ? "Saving..." : "Save changes"}
          </Button>
          <Link href="/centre" className={buttonClass("secondary")}>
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
              {canPickAdmin && <option value="branch_admin">Centre admin</option>}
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
        {branches.map((b) => (
          <input key={b.id} type="hidden" name="branchIds" value={b.id} />
        ))}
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
