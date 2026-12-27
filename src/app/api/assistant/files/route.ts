import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { AuthzError, toActionError, UserError } from "@/lib/action";
import { requirePerm, scopeOf } from "@/lib/auth";
import { limitUser, RateLimitError } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { saveAttachment } from "@/server/ai/agent/files";
import { MAX_SOURCE_BYTES } from "@/server/ai/testgen/bank";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new Response(null, { status: 403 });
  try {
    const user = await requirePerm("assistant.use");
    limitUser("uploads", user.id, "uploads");
    if (Number(req.headers.get("content-length")) > MAX_SOURCE_BYTES + 65536) throw new UserError("Choose a file up to 3 MB.");
    const file = (await req.formData().catch(() => null))?.get("file");
    if (!(file instanceof File)) throw new UserError("Choose a PDF, DOCX or TXT file.");
    return Response.json(await saveAttachment(await getDb(), scopeOf(user), file), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return Response.json({ error: toActionError(e).error }, { status: e instanceof RateLimitError ? 429 : e instanceof AuthzError ? 403 : 400 });
  }
}
