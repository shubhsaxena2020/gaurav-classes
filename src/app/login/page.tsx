import { redirect } from "next/navigation";
import { isDemoMode } from "@/db";
import { DEMO_LOGINS, DEMO_PASSWORD } from "@/db/seed";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";
import { getT } from "@/lib/locale";
import { LanguageToggle } from "@/components/language-toggle";
import { Brand } from "@/components/brand";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { t, locale } = await getT();
  const user = await getUser();
  if (user) redirect(homeFor(user.role));
  const { next } = await searchParams;
  const demo = isDemoMode();
  return (
    <main className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="grid-paper relative hidden flex-col justify-between overflow-hidden bg-ink p-12 text-white lg:flex">
        <div aria-hidden className="absolute -right-24 -top-24 size-96 rounded-full bg-brand/40 blur-3xl" />
        <div aria-hidden className="absolute -bottom-32 -left-16 size-96 rounded-full bg-accent/20 blur-3xl" />
        <div className="relative">
          <Brand tagline={t("app.tagline")} />
        </div>
        <div className="relative max-w-md">
          <h2 className="text-4xl font-extrabold leading-tight tracking-tight">One calm place to run every branch.</h2>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">Batches, fees, attendance and results for the whole centre, with each branch seeing only its own.</p>
          <ul className="mt-8 space-y-3 text-sm font-semibold text-white/90">
            {["Branch-scoped access for every role", "Every change recorded in an audit trail", "Built to work well on a phone"].map((x) => (
              <li key={x} className="flex items-center gap-3">
                <span className="grid size-5 place-items-center rounded-full bg-accent text-[11px] font-black text-ink">&#10003;</span>
                {x}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-ink-soft">&copy; Gaurav Classes</p>
      </section>

      <section className="flex items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center justify-between gap-3">
            <div className="lg:hidden">
              <Brand tagline={t("app.tagline")} onDark={false} />
            </div>
            <div className="ml-auto">
              <LanguageToggle locale={locale} label={t("lang.label")} />
            </div>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight">{t("login.title")}</h1>
          <p className="mt-2 text-sm text-muted">{t("login.subtitle")}</p>
          <LoginForm next={next ?? ""} labels={{ identifier: t("login.identifier"), password: t("login.password"), submit: t("login.submit"), submitting: t("login.submitting") }} demo={demo ? { accounts: DEMO_LOGINS.map((d) => ({ role: d.role, phone: d.phone })), password: DEMO_PASSWORD, note: t("login.demoNote") } : null} />
        </div>
      </section>
    </main>
  );
}
