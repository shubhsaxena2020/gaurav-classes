/**
 * Public-only outbound queries and the sink-level egress policy (WP-04; Codex C-01, H-01; plan A.2).
 *
 * A query is built ONLY from staff-typed topic text plus public syllabus terms, classified here, then pushed through the contract's
 * outbound serializer (deny by default). A student name, phone, DOB, id, URL or e-mail makes the part D3, which the serializer refuses.
 * The classifier is deliberately conservative: it knows a public vocabulary, accepts ordinary lower-case topic words, and treats any
 * capitalised word it does not recognise (a likely person name) as private. Callers should also pass `privateTerms` (names of students
 * and guardians loaded server-side) so a lower-case-typed name is caught too. The final defence is the sink check, which re-scans the
 * exact provider payload and allows only a fixed origin, path and key shape.
 */
import { OutboundDenied, denyByDefaultSerializer, type OutboundSerializer, type SerializedRequest } from "../core/contract";
import type { DataClass } from "../core/ids";

export const QUERY_MAX_CHARS = 160;
export const POLICY_VERSION = "public-v1";

/** Capitalised words that are public vocabulary (boards, exams, subjects, famous names attached to theorems and laws). Lower-case words are handled separately. */
const PUBLIC_PROPER = new Set(
  [
    "cbse", "icse", "isc", "ncert", "ncf", "nios", "cisce", "jee", "neet", "cuet", "nda", "ssc", "upsc", "ctet", "ugc", "net", "iit", "nit", "aiims", "sat", "gre", "ielts", "pyq", "mcq", "ncert", "board", "boards",
    "class", "grade", "std", "standard", "chapter", "unit", "term", "paper", "sample", "syllabus", "marking", "scheme", "blueprint", "pattern", "previous", "year", "years", "question", "questions", "solution", "solutions", "exam", "exams", "examination",
    "maths", "mathematics", "math", "physics", "chemistry", "biology", "science", "english", "hindi", "sanskrit", "history", "geography", "civics", "economics", "political", "social", "studies", "accountancy", "accounts", "business", "commerce", "computer", "informatics", "evs",
    "pythagoras", "pythagorean", "newton", "newtons", "ohm", "ohms", "boyle", "charles", "avogadro", "mendel", "euclid", "euclids", "archimedes", "kepler", "faraday", "lenz", "coulomb", "ampere", "bernoulli", "pascal", "hooke", "gauss", "fleming", "snell", "huygens", "bohr", "rutherford", "dalton", "mendeleev", "darwin", "lamarck", "heron", "herons", "thales", "cartesian", "indian", "india", "mughal", "french", "russian", "british",
    "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "a", "b", "c", "d", "q", "p", "r", "s", "t", "u",
  ],
);
const STOPWORDS = new Set("a an the of in on for to and or with from by at as is are what which how why when who whose class chapter topic about latest new old current official".split(" "));

export type QueryClass = { data: DataClass; reason?: string };
export type ClassifyOptions = { privateTerms?: readonly string[] };

const PATTERNS: [RegExp, string][] = [
  [/https?:\/\/|www\.|\b[a-z0-9-]+\.(com|in|org|net|edu|gov|io|co|ai|app|dev|me|info|biz|xyz)\b/i, "contains a URL or domain"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+|@/, "contains an e-mail address or handle"],
  [/(\+?\d[\d\s().-]{8,}\d)/, "contains a phone-like number"],
  [/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/, "contains a date that could be a birth date"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "contains an identifier"],
  [/\b[a-z]{2,}[-_]?\d{4,}\b|\b\d{5,}\b/i, "contains an identifier-like number"],
  [/[^A-Za-z0-9 ,.\-+()/&'%:]/, "contains characters outside the public query alphabet"],
];

const tokenize = (s: string): string[] => s.match(/[A-Za-z0-9']+/g) ?? [];

/** Classify one piece of outbound text. D0 only when it passes every check; otherwise D3 with a reason (the serializer then refuses it). */
export function classifyPublicText(text: string, o: ClassifyOptions = {}): QueryClass {
  const t = text.normalize("NFKC").trim();
  if (!t) return { data: "D3", reason: "empty" };
  if (t.length > QUERY_MAX_CHARS) return { data: "D3", reason: `longer than ${QUERY_MAX_CHARS} characters` };
  for (const [re, why] of PATTERNS) if (re.test(t)) return { data: "D3", reason: why };
  const toks = tokenize(t);
  const lower = toks.map((x) => x.toLowerCase());
  const priv = new Set((o.privateTerms ?? []).flatMap((p) => tokenize(p.normalize("NFKC")).map((x) => x.toLowerCase())).filter((x) => x.length >= 2));
  const hit = lower.find((x) => priv.has(x));
  if (hit) return { data: "D3", reason: "matches a student or guardian name" };
  // Multi-word private terms (e.g. "rahul sharma") also block as a phrase.
  const joined = ` ${lower.join(" ")} `;
  for (const p of o.privateTerms ?? []) {
    const phrase = tokenize(p.normalize("NFKC")).map((x) => x.toLowerCase()).join(" ");
    if (phrase.includes(" ") && joined.includes(` ${phrase} `)) return { data: "D3", reason: "matches a student or guardian name" };
  }
  for (const w of toks) {
    if (/^\d+$/.test(w) || w.length < 2) continue;
    if (PUBLIC_PROPER.has(w.toLowerCase()) || STOPWORDS.has(w.toLowerCase())) continue;
    if (/^[A-Z]/.test(w)) return { data: "D3", reason: "contains a capitalised word that is not public syllabus vocabulary (possible person name)" };
  }
  return { data: "D0" };
}

export type PublicQuerySpec = {
  /** Staff-typed topic text. Untrusted for privacy: it is classified, never sent as-is. */
  topic: string;
  /** Public syllabus terms (board, class, subject, chapter words). Classified the same way. */
  terms?: readonly string[];
};
export type BuiltQuery = { ok: true; query: string; serialized: SerializedRequest } | { ok: false; reason: string };

export type QueryOptions = ClassifyOptions & { provider: string; serializer?: OutboundSerializer };

/** The only way a research query is created. Never throws on a refusal: returns ok:false with a staff-readable reason. */
export function buildPublicQuery(spec: PublicQuerySpec, o: QueryOptions): BuiltQuery {
  const parts = [spec.topic, ...(spec.terms ?? [])].map((s) => s.normalize("NFKC").replace(/\s+/g, " ").trim()).filter(Boolean);
  const query = [...new Set(parts)].join(" ").trim();
  const cls = classifyPublicText(query, o);
  try {
    const serialized = (o.serializer ?? denyByDefaultSerializer).serialize({ provider: o.provider, purpose: "web_search", parts: [{ kind: "user", text: query, data: cls.data }] });
    return { ok: true, query, serialized };
  } catch (e) {
    if (e instanceof OutboundDenied) return { ok: false, reason: cls.reason ? `Search not sent: the query ${cls.reason}. Use only the public topic wording.` : `Search not sent (${e.reason}).` };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Sink-level egress policy (H-01): fixed origin, fixed path, fixed key shape, re-scan at the last hop
// ---------------------------------------------------------------------------------------------
export type EgressEndpoint = "firecrawl.search" | "firecrawl.scrape" | "jina.search" | "jina.read";
const SHAPES: Record<EgressEndpoint, { origin: string; path: RegExp; keys: readonly string[]; method: "GET" | "POST" }> = {
  "firecrawl.search": { origin: "https://api.firecrawl.dev", path: /^\/v2\/search$/, keys: ["query", "limit"], method: "POST" },
  "firecrawl.scrape": { origin: "https://api.firecrawl.dev", path: /^\/v2\/scrape$/, keys: ["url", "formats", "onlyMainContent"], method: "POST" },
  "jina.search": { origin: "https://s.jina.ai", path: /^\/$/, keys: ["q"], method: "GET" },
  "jina.read": { origin: "https://r.jina.ai", path: /^\/https:\/\/[^\s]+$/, keys: [], method: "GET" },
};
export class EgressDenied extends Error {
  constructor(readonly reason: string) {
    super(`egress denied: ${reason}`);
    this.name = "EgressDenied";
  }
}
export type EgressRequest = { endpoint: EgressEndpoint; url: string; method: string; body?: Record<string, unknown>; privateTerms?: readonly string[] };

/** Throws EgressDenied unless the exact request about to leave matches the allowlisted shape and its free text is public. */
export function assertEgress(r: EgressRequest): void {
  const shape = SHAPES[r.endpoint];
  if (!shape) throw new EgressDenied("unknown endpoint");
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    throw new EgressDenied("bad url");
  }
  if (u.origin !== shape.origin) throw new EgressDenied("origin is not the fixed provider origin");
  if (u.username || u.password || u.hash) throw new EgressDenied("url carries credentials or a fragment");
  if (!shape.path.test(decodeURI(u.pathname + (r.endpoint === "jina.read" ? u.search : "")))) throw new EgressDenied("path is not allowlisted");
  if (r.method !== shape.method) throw new EgressDenied("method not allowed");
  const keys = Object.keys(r.body ?? {});
  if (keys.some((k) => !shape.keys.includes(k))) throw new EgressDenied(`unexpected body field: ${keys.find((k) => !shape.keys.includes(k))}`);
  const qkeys = [...u.searchParams.keys()];
  if (r.endpoint !== "jina.read" && qkeys.some((k) => !shape.keys.includes(k))) throw new EgressDenied("unexpected query parameter");
  const free = r.endpoint === "firecrawl.search" ? [String(r.body?.query ?? "")] : r.endpoint === "jina.search" ? [u.searchParams.get("q") ?? ""] : [];
  for (const text of free) {
    const c = classifyPublicText(text, { privateTerms: r.privateTerms });
    if (c.data !== "D0") throw new EgressDenied(`outbound text is not public (${c.reason})`);
  }
}
