import { PageSkeleton } from "@/components/ui/skeleton";

/** Shown at once when any page in the signed-in area is opening, until its server render streams in. */
export default function Loading() {
  return <PageSkeleton />;
}
