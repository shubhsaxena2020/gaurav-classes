import { z } from "zod";
import { getDb } from "@/db";
import { toActionError } from "@/lib/action";
import { sameOrigin } from "@/lib/same-origin";
import { assistantContext } from "@/server/ai/agent/request";
import { control, owned, type Row } from "@/server/ai/agent/projects/store";
import { schedule } from "@/server/ai/agent/projects/worker";

export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store" };
function summary(row: Row, owner: boolean) {
  const { book, calls, elapsed, output, error } = row.data;
  let remaining = 0;
  let slots = row.status === "running" && (book?.spec.kind !== "report" || book.sources) ? 4 : 0;
  const parts =
    book?.parts.map((p, i) => {
      let state: string = p.state;
      if (p.state !== "done") {
        remaining += p.state === "writing" ? 2 : 1;
        if (!slots || (row.data.retry !== undefined && i !== row.data.retry)) state = "queued";
        else slots--;
      }
      const chapter = book.plan.chapters[p.chapter];
      const title = p.topic === undefined ? chapter.title + " · practice" : chapter.topics[p.topic];
      return { title, state, batch: p.batch + 1 };
    }) ?? [];
  const price = Number(process.env.AI_PROJECT_RUPEES_PER_CALL);
  return Response.json(
    {
      title: book?.plan.title ?? "Preparing the outline",
      status: row.status,
      version: row.version,
      parts,
      output,
      error,
      estimate: remaining && calls >= 5 ? Math.ceil(((elapsed / calls) * remaining) / 60000) : null,
      cost: owner
        ? calls +
          " model calls · " +
          (Number.isFinite(price) && price >= 0
            ? "estimated ₹" + (calls * price).toFixed(2)
            : (process.env.AI_AGENT_MODEL || process.env.AI_MODEL) === "iceman-contributor-free"
              ? "₹0 on free model"
              : "price unavailable")
        : undefined,
    },
    { headers },
  );
}
export async function GET(req: Request) {
  try {
    const { db, scope } = await assistantContext();
    const query = new URL(req.url).searchParams;
    const row = await owned(db, scope, z.uuid().parse(query.get("id")));
    const file = query.get("file");
    if (file) {
      if (!row.files || !row.data.output?.names.includes(file)) return new Response(null, { status: 404 });
      const type = file.endsWith(".svg")
        ? "image/svg+xml"
        : file.endsWith(".pdf")
          ? "application/pdf"
          : file.endsWith(".epub")
            ? "application/epub+zip"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      return new Response(new Uint8Array(Buffer.from(row.files[file], "base64")), {
        headers: {
          ...headers,
          "Content-Type": type,
          "Content-Security-Policy": "default-src 'none'; img-src data:; sandbox",
          "Content-Disposition":
            (query.has("download") ? "attachment" : "inline") + '; filename="v' + row.version + "-" + file + '"',
        },
      });
    }
    if (row.status === "running" && (!row.expires || row.expires < new Date())) schedule(db, row.id);
    return summary(row, scope.role === "super_admin");
  } catch {
    return new Response(null, { status: 404 });
  }
}
export async function POST(req: import("next/server").NextRequest) {
  try {
    const token = req.headers.get("x-project-step");
    if (token) {
      const { id } = z.object({ id: z.uuid() }).parse(await req.json());
      schedule(await getDb(), id, z.uuid().parse(token));
      return new Response(null, { status: 202 });
    }
    if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json"))
      return new Response(null, { status: 403 });
    const { db, scope } = await assistantContext();
    const { id, action, part } = z
      .object({ id: z.uuid(), action: z.enum(["stop", "resume", "retry"]), part: z.number().int().nonnegative().optional() })
      .parse(await req.json());
    const row = await control(db, scope, id, action, part);
    if (row.status === "running") schedule(db, id);
    return summary(row, scope.role === "super_admin");
  } catch (e) {
    return Response.json({ error: toActionError(e).error }, { status: 400 });
  }
}
