import Link from "@/components/ui/link";
import { branchId } from "@/db/exam-config";
import { getDb, isDemoMode } from "@/db";
import { getT } from "@/lib/locale";
import { listPublicBatches, listPublicBranches } from "@/server/admissions";
import { Site } from "@/components/pages/site";
import intro from "@/components/intro/intro.module.css";
import s from "@/components/pages/forms.module.css";
import { RegisterForm } from "@/components/academic-forms";
import { SiteAgent } from "@/components/site-agent";
import { isAiEnabled } from "@/server/ai/service";
import { agentDisabled } from "@/server/ai/agent/llm";

export const metadata = { title: "Request admission", description: "Send your admission request to Gaurav Classes in Kanpur and confirm your batch and fees with the centre.", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const { t } = await getT();
  const db = await getDb();
  const [branches, batches] = await Promise.all([listPublicBranches(db), listPublicBatches(db)]);
  const sample = isDemoMode() || branches.some(b => b.id === branchId);
  const assistant = branches[0] && !agentDisabled() && await isAiEnabled(db, branches[0].id, "assistant");
  return (
    <Site course>
      <div className={`${s.fields} ${s.admission}`}>
        <div className={s.flight}>
          <h1>{t("register.title")}</h1>
          <svg viewBox="0 0 420 200" aria-hidden>
            <path d="M5 134C145 230 193 79 120 109S158 231 290 88" fill="none" stroke="currentColor" strokeDasharray="9 9" strokeWidth="3" />
            <path fill="var(--red)" d="M206 56 411 6 276 89Z" />
            <path fill="#9f210f" d="m276 89 135-83-115 129Z" />
            <path fill="var(--paper)" d="m291 86 120-80-115 129Z" />
            <path fill="var(--gold)" d="M291 86 411 6l-45 117Z" />
          </svg>
        </div>
        <div className={s.desk}>
          <div className={s.request}>
            <h2>Student details</h2>
            <p>Enter your name and mobile number. You can choose a batch later.</p>
            {sample && <span className={intro.sample}>Sample batches</span>}
            <RegisterForm
              branches={branches}
              batches={batches.map((b) => ({ id: b.id, branchId: b.branchId, label: `${b.name} (${b.programmeName}${b.timing ? `, ${b.timing}` : ""})` }))}
            />
          </div>
          <div className={s.help}>
            <h2>What happens next?</h2>
            <p>The centre will call to confirm your batch, fees and admission. No payment is due here.</p>
            <Link href="/contact">Contact the centre</Link>
            {assistant && <SiteAgent />}
          </div>
        </div>
      </div>
    </Site>
  );
}
