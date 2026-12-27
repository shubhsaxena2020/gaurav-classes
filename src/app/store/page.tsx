import { redirect } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { getUser } from "@/lib/auth";
import { catalogue } from "@/server/store-products";
import { Catalogue } from "@/components/store/catalogue";
import { Brand } from "@/components/brand";
import { LinkButton } from "@/components/ui";

export const metadata = { title: "Study store" };
export default async function Store() {
  const user = await getUser();
  if (user) redirect(user.role === "student" || user.role === "parent" ? "/shop" : "/products");
  const { branch, items } = await catalogue(await getDb());
  return <main className="mx-auto max-w-[90rem] px-4 pb-24 sm:px-8">
    <header className="mb-7 flex items-center justify-between border-b border-line py-5">
      <Brand tagline="Kanpur" /><LinkButton href="/login" variant="secondary" size="sm">Sign in</LinkButton>
    </header>
    <Catalogue items={items} payee={branch} token={crypto.randomUUID()} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} />
  </main>;
}
