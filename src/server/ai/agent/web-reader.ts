import { parse } from "next/dist/compiled/node-html-parser";
import { extractPdfText } from "../testgen/extract";
import { bounded, fetchPage } from "./web-fetch";

export function official(host: string) {
  return /(^|\.)(ssc\.gov\.in|ibps\.in|uppbpb\.gov\.in|rrb[a-z0-9-]*\.gov\.in|upsssc\.gov\.in|joinindianarmy\.nic\.in|afcat\.cdac\.in|afcat\.edcil\.co\.in|careerairforce\.gov\.in|upsc\.gov\.in|nda\.nic\.in)$/i.test(host.replace(/\.$/, ""));
}

// Every quote is a contiguous slice of the page's extracted text. Rank nearby sentences together.
export function passages(text: string, focus: string) {
  const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\d]{3,}/gu) ?? [];
  const words = new Set(tokens(focus).filter(w => !/^(the|and|for|what|from|this|page|read|with|show|https)$/.test(w)));
  const parts = text.match(/.{1,220}(?:\s|$)|.{1,220}/gu) ?? [];
  const ranked = parts.map((part, i) => ({
    i, score: new Set(tokens(part).filter(w => words.has(w))).size,
  })).sort((a, b) => b.score - a.score);
  if (!ranked.length) throw Error("No readable text");
  const quote = parts[ranked[0].i].trim();
  const keep = new Set<number>();
  for (const { i } of ranked) {
    for (const j of [i, i - 1, i + 1]) if (parts[j] && keep.size < 24) keep.add(j);
    if (keep.size >= 24) break;
  }
  const excerpts = [...keep].sort((a, b) => a - b).map(i => (i && !keep.has(i - 1) ? " … " : "") + parts[i]).join("");
  return { quote, excerpts };
}

export async function readPage(raw: string, focus: string, check: (address: string) => void, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(12_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const { bytes, type, url } = await fetchPage(raw, signal, check);
  let title = url.hostname;
  let text: string;
  if (type === "application/pdf") {
    const pdf = await bounded(extractPdfText(bytes, { hardMaxPages: 600, maxPages: 100, maxChars: 250_000, timeoutMs: 8000 }), signal);
    text = pdf.pages.join(" ");
  } else if (type === "text/plain") text = bytes.toString("utf8");
  else {
    const root = parse(bytes.toString("utf8"));
    title = root.querySelector("title")?.text.trim().slice(0, 160) || title;
    for (const tag of root.querySelectorAll("script, style, noscript, svg, template, head")) tag.remove();
    text = (root.querySelector("main") ?? root).structuredText;
  }
  const body = text.replace(/\s+/g, " ").trim().slice(0, 250_000);
  const { quote, excerpts } = passages(body, focus);
  signal.throwIfAborted();
  // A script-rendered homepage may expose only a loading indicator and its document title.
  return { title, url: url.href, official: official(url.hostname), quote: body.length < 25 && title !== url.hostname ? title : quote, excerpts };
}
