import { redirect } from "next/navigation";

export default async function LearnBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  redirect("/learn?class=" + encodeURIComponent((await params).batchId));
}
