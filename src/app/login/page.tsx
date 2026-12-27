import { redirect } from "next/navigation";
import { isDemoMode } from "@/db";
import { DEMO_LOGINS, DEMO_PASSWORD } from "@/db/seed";
import { pilotAccounts } from "@/db/exam-config";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";
import { getT } from "@/lib/locale";
import Image from "next/image";
import Link from "@/components/ui/link";
import { Site } from "@/components/pages/site";
import s from "@/components/pages/forms.module.css";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in", description: "Sign in to Gaurav Classes as a student, parent or member of staff." };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { t } = await getT();
  const user = await getUser();
  if (user) redirect(homeFor(user.role));
  const { next } = await searchParams;
  const demo = isDemoMode() && process.env.DEMO_PILOT !== "1";
  return (
    <Site>
      <div className={s.login}>
        <div className={s.welcome}>
          <h1>{t("login.title")}</h1>
          <Image src="/brand/kanpur-auto-small.webp" alt="" width={540} height={540} unoptimized loading="eager" fetchPriority="high" />
        </div>
        <section className={s.ticket}>
          <h2>Sign in</h2>
          <p>Students, parents and staff</p>
          <LoginForm next={next ?? ""} labels={{ identifier: t("login.identifier"), password: t("login.password"), submit: t("login.submit"), submitting: t("login.submitting") }} demo={demo ? { accounts: process.env.DEMO_DATASET === "exam" ? pilotAccounts.map(a => ({ role: a.label, phone: a.phone })) : DEMO_LOGINS.map((d) => ({ role: d.role, phone: d.phone })), password: DEMO_PASSWORD, note: "Sample accounts reset when the server restarts." } : null} />
          <p className={s.stub}>New here? <Link href="/register">Request admission</Link></p>
        </section>
      </div>
    </Site>
  );
}
