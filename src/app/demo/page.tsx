import { notFound } from "next/navigation";
import { getUser } from "@/lib/auth";
import { Site } from "@/components/intro/site";
import intro from "@/components/intro/intro.module.css";
import forms from "@/components/pages/forms.module.css";
import s from "./demo.module.css";
import { pilotEnabled, pilotOwner } from "@/server/demo-pilot";
import { pilotAccounts } from "@/db/exam-config";
import { cookies } from "next/headers";
import { DEMO_COOKIE, hasPilotAccess } from "@/server/demo-access";
import { Accounts, CodeForm, Show } from "./pilot";

export const dynamic = "force-dynamic";
export const metadata = { title: "Centre demo", robots: { index: false, follow: false } };

export default async function DemoPage() {
  if (!pilotEnabled()) notFound();
  const unlocked = await hasPilotAccess((await cookies()).get(DEMO_COOKIE)?.value);
  const owner = unlocked && pilotOwner(await getUser());
  return (
    <Site course>
      <div className={`${s.demo} ${forms.fields}`}>
        <div className={s.heading}>
          <h1>{unlocked ? "Choose a view" : "Centre demo"}</h1>
          <span className={intro.sample}>Sample data</span>
        </div>
        <div className={s.desk}>
          {owner ? <Show /> : (
            <svg className={s.keys} viewBox="0 0 520 340" aria-hidden>
              <g transform="rotate(-25 256 170)">
                <path fill="#c46a08" d="M186 119h243l45 43-42 46-42-30-31 30-31-30-34 30-17-24h-91Z" />
                <path fill="var(--gold)" d="M186 107h243l45 43-42 46-42-30-31 30-31-30-34 30-17-24h-91Z" />
                <path fill="#e9930b" d="M187 131h239l14 14H187Z" />
                <rect x="58" y="58" width="190" height="190" rx="44" fill="#063e32" />
                <rect x="58" y="42" width="190" height="190" rx="44" fill="var(--red)" />
                <rect x="85" y="96" width="24" height="72" rx="12" fill="var(--sky)" />
                <text x="125" y="178" fill="var(--paper)">GC</text>
                <path d="M91 136C-30 150-11 271 68 247Q99 238 104 217" fill="none" stroke="var(--paper)" strokeWidth="14" strokeLinecap="round" />
                <path fill="var(--paper)" d="m275 77 33-52 12 12Zm62 8 88-43 4 17ZM271 221l38 43-17 5Z" />
              </g>
            </svg>
          )}
          {unlocked ? (
            <section className={s.accounts}>
              <p>Sign in with a sample account. Each view uses the same centre.</p>
              <Accounts accounts={pilotAccounts.map(({ name, role, label }) => ({ name, role, label }))} />
            </section>
          ) : <CodeForm />}
        </div>
      </div>
    </Site>
  );
}
