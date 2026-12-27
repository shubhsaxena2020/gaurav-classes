import { notFound } from "next/navigation";
import { getUser } from "@/lib/auth";
import { Brand } from "@/components/brand";
import { pilotEnabled, pilotOwner } from "@/server/demo-pilot";
import { pilotAccounts } from "@/db/exam-config";
import { cookies } from "next/headers";
import { DEMO_COOKIE, hasPilotAccess } from "@/server/demo-access";
import { Accounts, CodeForm, Show } from "./pilot";

export const dynamic = "force-dynamic";
export const metadata = { title: "Centre demo", robots: { index: false, follow: false } };

export default async function DemoPage() {
  if (!pilotEnabled()) notFound();
  if (!await hasPilotAccess((await cookies()).get(DEMO_COOKIE)?.value)) {
    return <main className="mx-auto max-w-md space-y-6 px-4 py-12">
      <Brand tagline="Kanpur" />
      <CodeForm />
    </main>;
  }
  const user = await getUser();
  return (
    <main className={`mx-auto grid items-start gap-6 px-4 py-8 sm:py-12 ${pilotOwner(user) ? "max-w-4xl md:grid-cols-2" : "max-w-xl"}`}>
      <div className="col-span-full flex items-center justify-between">
        <Brand tagline="Kanpur" />
        <span className="rounded-full bg-warn-tint px-3 py-1 text-xs font-bold text-warn">Sample data</span>
      </div>
      {pilotOwner(user) && <Show />}
      <section>
        <h1 className="text-2xl font-bold">Choose a view</h1>
        <p className="mt-1 text-sm text-muted">Sign in with a sample account. Each view uses the same centre.</p>
        <Accounts accounts={pilotAccounts.map(({ name, role, label }) => ({ name, role, label }))} />
      </section>
    </main>
  );
}
