import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { centreNow } from "@/server/live-dashboard";
import { LiveDashboard } from "./screen";

export default async function LivePage() {
  const scope = scopeOf(await requirePath("/live"));
  return <LiveDashboard data={await centreNow(await getDb(), scope)} sample={isDemoMode() || process.env.DEMO_PILOT === "1"} />;
}
