import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { UserError } from "@/lib/errors";
import { revalidatePath } from "next/cache";
import Image from "next/image";
import { letterhead, saveLetterhead } from "@/server/ai/agent/documents/letterhead";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { CentreForm } from "@/components/forms";
import { Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Centre" };
export const dynamic = "force-dynamic";

/** The one centre: contact details, receipt numbering and the UPI address on receipts. The owner edits; admins read. */
export default async function CentrePage({ searchParams }: { searchParams: Promise<{ letterhead?: string }> }) {
  const status = (await searchParams).letterhead;
  const user = await requirePath("/centre");
  const [centre] = await listBranches(await getDb(), scopeOf(user));
  if (!centre) return <EmptyState title="Centre not set up" body="Ask the system administrator." />;
  const manage = can(user.role, "branches.manage");
  const settings = manage ? await letterhead(await getDb(), centre.id) : undefined;
  async function saveLetterheadAction(form: FormData) {
    "use server";
    const owner = await requirePath("/centre");
    try {
      await saveLetterhead(await getDb(), scopeOf(owner), form);
    } catch (error) {
      if (error instanceof UserError) redirect("/centre?letterhead=invalid");
      throw error;
    }
    revalidatePath("/centre");
    redirect("/centre?letterhead=saved");
  }
  return (
    <>
      <PageHeader title="Centre settings" subtitle={manage ? "Contact details, GSTIN, receipt numbering and UPI payments." : "The centre's details. Ask the owner to change them."} />
      {manage ? (
        <>
          <CentreForm branch={centre} />
          <Card className="mt-5 max-w-2xl p-6">
            <form action={saveLetterheadAction} className="grid gap-4 text-sm">
              <h2 className="text-lg font-semibold">Letterhead for assistant files</h2>
              <p className="text-muted">Files use the name, address and phone saved above. Both fields below are optional.</p>
              {status === "saved" && <p role="status">Letterhead saved.</p>}
              {status === "invalid" && <p role="alert">Check the logo type and size, and use one line for the signature.</p>}
              <input type="hidden" name="branch" value={centre.id} />
              {settings?.logo && <div className="flex items-center gap-4">
                <Image unoptimized alt="Current centre logo" width={64} height={64} src={settings.logo} />
                <label><input type="checkbox" name="remove" /> Remove logo</label>
              </div>}
              <label className="grid gap-1">Logo (PNG or JPEG, up to 750 KB and 4 megapixels)
                <input type="file" name="logo" accept="image/png,image/jpeg" />
              </label>
              <label className="grid gap-1">Signature line label
                <input name="signature" maxLength={60} defaultValue={settings?.signature} className="rounded-md border p-2" />
              </label>
              <button type="submit" className="w-fit rounded-md bg-brand px-4 py-2 font-semibold text-brand-fg">Save letterhead</button>
            </form>
          </Card>
        </>
      ) : (
        <Card className="max-w-2xl p-6">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {[["Name", centre.name], ["Address", centre.address], ["Phone", centre.phone], ["Receipt prefix", centre.receiptPrefix], ["UPI ID", centre.upiVpa]].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-semibold text-muted">{k}</dt>
                <dd className="font-semibold">{v || "-"}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </>
  );
}
