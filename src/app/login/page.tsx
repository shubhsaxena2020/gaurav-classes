import { redirect } from "next/navigation";
import { isDemoMode } from "@/db";
import { DEMO_LOGINS, DEMO_PASSWORD } from "@/db/seed";
import { pilotAccounts } from "@/db/exam-config";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";
import { getT } from "@/lib/locale";
import { Brand } from "@/components/brand";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { t } = await getT();
  const user = await getUser();
  if (user) redirect(homeFor(user.role));
  const { next } = await searchParams;
  const demo = isDemoMode() && process.env.DEMO_PILOT !== "1";
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-line bg-surface-2 p-12 text-foreground lg:flex">
        <div className="relative">
          <Brand tagline={t("app.tagline")} />
        </div>
        <div className="relative max-w-md">
          <h2 className="font-[family-name:var(--font-display)] text-5xl font-bold leading-[1.05] tracking-tight">Every class marked, every fee in its place.</h2>
          <p className="mt-5 text-base leading-relaxed text-muted">Batches, attendance, fees and test results for the whole centre.</p>
          {/* A small report-card, the thing a coaching centre actually hands out. Decorative. */}
          <div aria-hidden className="mt-9 flex items-center gap-5 rounded-2xl border border-line bg-surface p-5 shadow-card">
            <div className="relative grid size-16 place-items-center">
              <svg viewBox="0 0 64 64" className="size-16 -rotate-90">
                <circle cx="32" cy="32" r="27" fill="none" stroke="var(--line)" strokeWidth="7" />
                <circle cx="32" cy="32" r="27" fill="none" stroke="var(--brand)" strokeWidth="7" strokeLinecap="round" strokeDasharray="170" strokeDashoffset="14" />
              </svg>
              <span className="absolute text-sm font-bold">92%</span>
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold">Attendance this month</p>
              <p className="mt-0.5 text-xs text-muted">Sample · SSC CGL Morning</p>
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand-tint px-2.5 py-0.5 text-xs font-bold text-brand">
                <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.2 3L13 4.5" /></svg>
                On track
              </p>
            </div>
          </div>
        </div>
        <p className="relative text-xs text-muted">&copy; Gaurav Classes</p>
      </section>

      <section className="flex items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center justify-between gap-3">
            <div className="lg:hidden">
              <Brand tagline={t("app.tagline")} onDark={false} />
            </div>
          </div>
          <h1 className="text-3xl font-bold tracking-tight">{t("login.title")}</h1>
          <p className="mt-2 text-sm text-muted">{t("login.subtitle")}</p>
          <LoginForm next={next ?? ""} labels={{ identifier: t("login.identifier"), password: t("login.password"), submit: t("login.submit"), submitting: t("login.submitting") }} demo={demo ? { accounts: process.env.DEMO_DATASET === "exam" ? pilotAccounts.map(a => ({ role: a.label, phone: a.phone })) : DEMO_LOGINS.map((d) => ({ role: d.role, phone: d.phone })), password: DEMO_PASSWORD, note: t("login.demoNote") } : null} />
          <p className="mt-8 text-sm text-muted"><a href="/results" className="font-semibold text-brand hover:underline">See our students&apos; results</a></p>
        </div>
      </section>
    </main>
  );
}
