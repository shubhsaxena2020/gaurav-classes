import Link from "@/components/ui/link";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";
import { getT } from "@/lib/locale";
import { buttonClass } from "@/components/ui";

export const metadata = { title: "No access" };

export default async function ForbiddenPage() {
  const { t } = await getT();
  const user = await getUser();
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-md text-center">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">403</p>
        <h1 className="mt-2 text-2xl font-extrabold tracking-tight">{t("forbidden.title")}</h1>
        <p className="mt-2 text-sm text-muted">{t("forbidden.body")}</p>
        <Link href={user ? homeFor(user.role) : "/login"} className={buttonClass("primary", "md", "mt-6")}>
          {user ? "Go to my home" : "Sign in"}
        </Link>
      </div>
    </main>
  );
}
