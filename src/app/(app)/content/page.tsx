import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { workableBatches } from "@/server/access";
import { staffLibraries } from "@/server/content";
import { uploadsAvailable } from "@/server/storage";
import { StudyMaterial } from "@/components/content-forms";

export const metadata = { title: "Study material" };
export const dynamic = "force-dynamic";

export default async function ContentPage({ searchParams }: { searchParams: Promise<{ class?: string }> }) {
  const user = await requirePath("/content");
  const db = await getDb();
  const batches = await workableBatches(db, scopeOf(user));
  const filter = (await searchParams).class;
  return <StudyMaterial libraries={await staffLibraries(db, batches)} userId={user.id}
    initial={batches.find(b => b.id === filter)?.id ?? ""} canUpload={uploadsAvailable()} />;
}
