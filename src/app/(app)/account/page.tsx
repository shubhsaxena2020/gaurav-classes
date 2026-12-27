import type { Metadata } from "next";
import { requirePath } from "@/lib/auth";
import { can, ROLE_LABEL } from "@/lib/permissions";
import { LinkButton, PageHeader } from "@/components/ui";
import { Avatar } from "@/components/ui/avatar";
import { ChangePasswordForm } from "./change-password-form";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage() {
  const user = await requirePath("/account");
  return (
    <>
      <PageHeader title="Account" subtitle="Your sign-in details." actions={can(user.role, "branches.manage") && <LinkButton href="/centre" variant="secondary">Centre settings · GSTIN</LinkButton>} />
      <div className="mb-6 flex items-center gap-4">
        <Avatar name={user.name} size={56} />
        <div>
          <p className="text-lg font-bold">{user.name}</p>
          <p className="text-sm text-muted">{ROLE_LABEL[user.role]}</p>
        </div>
      </div>
      <ChangePasswordForm />
    </>
  );
}
