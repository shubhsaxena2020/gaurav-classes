import Link from "@/components/ui/link";
import { branchId } from "@/db/exam-config";
import { getDb } from "@/db";
import { getT } from "@/lib/locale";
import { listPublicBatches, listPublicBranches } from "@/server/admissions";
import { Brand } from "@/components/brand";
import { RegisterForm } from "@/components/academic-forms";
import { SiteAgent } from "@/components/site-agent";
import { isAiEnabled } from "@/server/ai/service";
import { agentDisabled } from "@/server/ai/agent/llm";

export const metadata = { title: "Request admission", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const { t } = await getT();
  const db = await getDb();
  const [branches, batches] = await Promise.all([listPublicBranches(db), listPublicBatches(db)]);
  return (
    <main className="min-h-screen bg-background">
      <header className="border-b border-line bg-surface px-4 py-5 sm:px-8">
        <div className="mx-auto flex max-w-3xl items-center justify-between">
          <Brand tagline={branches.some(b => b.id === branchId) ? "Sample batches" : t("app.tagline")} />
          <Link href="/login" className="text-sm font-semibold text-muted hover:text-foreground">
            {t("register.back")}
          </Link>
        </div>
      </header>
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 sm:py-12">
        <h1 className="text-3xl font-extrabold tracking-tight">{t("register.title")}</h1>
        <p className="mt-2 text-sm text-muted">{t("register.subtitle")}</p>
        {branches[0] && !agentDisabled() && await isAiEnabled(db, branches[0].id, "assistant") && <SiteAgent/>}
        <div className="mt-8 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-8">
          <RegisterForm
            branches={branches}
            batches={batches.map((b) => ({ id: b.id, branchId: b.branchId, label: `${b.name} (${b.programmeName}${b.timing ? `, ${b.timing}` : ""})` }))}
          />
        </div>
        <p className="mt-6 text-xs text-muted">This form only sends a request. Fees are confirmed by the centre; nothing is paid online.</p>
      </div>
    </main>
  );
}
