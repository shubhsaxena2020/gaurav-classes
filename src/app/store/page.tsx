import { redirect } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { getUser } from "@/lib/auth";
import { catalogue } from "@/server/store-products";
import { Catalogue } from "@/components/store/catalogue";
import { Site } from "@/components/pages/site";
import forms from "@/components/pages/forms.module.css";
import s from "@/components/pages/store.module.css";

export const metadata = { title: "Study store" };
export default async function Store() {
  const user = await getUser();
  if (user) redirect(user.role === "student" || user.role === "parent" ? "/shop" : "/products");
  const { branch, items } = await catalogue(await getDb());
  return (
    <Site>
      <div className={`${forms.fields} ${s.shop}`}>
        <Catalogue items={items} payee={branch} token={crypto.randomUUID()} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} />
      </div>
    </Site>
  );
}
