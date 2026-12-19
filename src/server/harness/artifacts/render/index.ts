/**
 * The ONLY entry to the renderers. Each renderer is imported dynamically, on demand, so nothing here is traced into
 * (or evaluated by) code paths that never render (H-11). Renders are bounded by LIMITS.renderMs and the output cap.
 */
import { parseDocSpec, type Audience } from "../docspec";
import { LIMITS, type ArtifactKind } from "../limits";

export class RenderFailed extends Error {
  constructor(readonly code: "too_large" | "timeout" | "unsupported", msg: string) {
    super(msg);
  }
}

export type Rendered = { kind: ArtifactKind; bytes: Buffer };

/** Size-checks and validates the spec FIRST, then renders. Throws DocSpecTooLarge before any renderer is loaded. */
export async function renderDocSpec(rawSpec: unknown, kind: ArtifactKind, audience: Audience = "student"): Promise<Rendered> {
  const spec = parseDocSpec(rawSpec);
  const work = (async (): Promise<Buffer> => {
    if (kind === "csv") return (await import("./csv")).renderCsv(spec, audience);
    if (kind === "html") return (await import("./html")).renderHtml(spec, audience);
    if (kind === "pdf") return (await import("./pdf")).renderPdf(spec, audience);
    throw new RenderFailed("unsupported", `unsupported artifact kind: ${String(kind)}`);
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new RenderFailed("timeout", "render exceeded its time limit")), LIMITS.renderMs);
  });
  try {
    const bytes = await Promise.race([work, limit]);
    if (bytes.length > LIMITS.artifactBytes) throw new RenderFailed("too_large", `rendered file is ${bytes.length} bytes (cap ${LIMITS.artifactBytes})`);
    return { kind, bytes };
  } finally {
    clearTimeout(timer);
  }
}
