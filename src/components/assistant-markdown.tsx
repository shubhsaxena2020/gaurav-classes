"use client";

import { useState, type ReactNode } from "react";
import { ArrowUpRight, Copy } from "lucide-react";
import type { Role } from "@/lib/permissions";
import type { TurnCard } from "@/server/ai/agent/loop";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui";
import { allowedPage, nextButtons } from "./assistant-buttons";

function formula(value: string) {
  const symbols: Record<string, string> = { times: "×", div: "÷", cdot: "·", pm: "±", pi: "π", leq: "≤", geq: "≥", approx: "≈",
    equiv: "≡", Rightarrow: "⇒", circ: "°", Omega: "Ω", lambda: "λ", left: "", right: "", "%": "%" };
  let plain = value.replace(/\\(?:[ ,;:]|qquad\b|quad\b)/g, " ").replace(/\\!/g, "");
  for (let depth = 0; depth < 8; depth++) {
    const prior = plain;
    plain = plain.replace(/\\(?:text|mathrm|mathbf|operatorname|boxed)\{([^{}]*)\}/g, "$1")
      .replace(/\\[dt]?frac\s*(?:\{([^{}]*)\}|([\da-zA-Z]))\s*(?:\{([^{}]*)\}|([\da-zA-Z]))/g, "($1$2) / ($3$4)")
      .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
      .replace(/\\pmod\s*(?:\{([^{}]+)\}|(\d+))/g, " (mod $1$2)");
    if (plain === prior) break;
  }
  return plain.replace(/\\([a-zA-Z]+|%)/g, (command, key) => Object.hasOwn(symbols, key) ? symbols[key] : command)
    .split(/(\^(?:\{[^{}]+\}|\d+)|_(?:\{[^{}]+\}|\d+))/g)
    .map((part, i) => {
      if (!(i % 2)) return part;
      const power = part.slice(1).replace(/[{}]/g, "");
      return part.startsWith("^") ? <sup key={i}>{power}</sup> : <sub key={i}>{power}</sub>;
    });
}

// Keep input as React text. No HTML parser, external images or model-supplied links.
function inline(line: string, links?: ReactNode[]): ReactNode {
  return line.split(/(\0\d+\0|\*\*[^*]+\*\*|\$\$[^$]+\$\$|\$[^$]+\$|\\\(.+?\\\)|\\\[.+?\\\]|[a-zA-Z0-9]+\^\d+)/g).map((part, i) => {
    if (!(i % 2)) return part;
    if (part.startsWith("\0")) return links?.[Number(part.slice(1, -1))];
    if (part.startsWith("**")) return <strong key={i}>{inline(part.slice(2, -2), links)}</strong>;
    const n = part.startsWith("$$") || part.startsWith("\\") ? 2 : part.startsWith("$") ? 1 : 0;
    return <span key={i} className="font-serif text-[1.08em]">{formula(n ? part.slice(n, -n) : part)}</span>;
  });
}

export function DataTable({ columns, rows, label, limit, links }: { links?: ReactNode[]; limit?: number; columns?: string[]; rows: string[][]; label: string }) {
  return <div role="region" tabIndex={0} aria-label={label + " table"} className="@container max-h-[60vh] overflow-auto rounded-xl border border-line print:max-h-none print:overflow-visible">
    {(columns?.length ?? 0) >= 5 && <p className="no-print sticky left-0 hidden px-3 py-1.5 text-xs text-muted @max-[25rem]:block">Swipe left for more columns</p>}
    <table aria-label={label} className="tabular w-full text-left text-sm [overflow-wrap:normal] print:[overflow-wrap:anywhere]">
      {columns?.length ? <thead className="sticky top-0 bg-surface-2 text-muted"><tr>
        {columns.map((cell, i) => <th className="min-w-20 px-3 py-2 font-semibold print:min-w-0" scope="col" key={i}>{inline(cell, links)}</th>)}
      </tr></thead> : null}
      <tbody className="divide-y divide-line">
        {rows.map((row, i) => <tr key={i} className={limit && i >= limit ? "hidden print:table-row" : undefined}>{row.map((cell, j) => <td className="px-3 py-2 align-top" key={j}>{inline(String(cell), links)}</td>)}</tr>)}
      </tbody>
    </table>
  </div>;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(s => s.trim());
const list = /^\s*([-*+]|\d+[.)])\s+(.+)/;

type AnswerContext = { role?: Role; cards?: TurnCard[]; question?: string };
const web = /https?:\/\/[^\s<>)\]]+/gi;
const trimAddress = (url: string) => url.replace(/[.,;!?]+$/, "");

// Only link destinations we can account for. A caption is useful even without a link.
function answerText(text: string, { role, cards, question }: AnswerContext = {}, links?: ReactNode[]) {
  const sources = new Set(question?.match(web)?.map(trimAddress));
  for (const url of sources) if (URL.canParse(url)) sources.add(new URL(url).href);
  const files = new Set<string>();
  for (const card of cards ?? []) {
    if (card.type === "sources") for (const item of card.items) sources.add(item.url);
    if (card.type === "link") sources.add(card.href);
    if (card.type === "file") files.add(card.href);
  }
  function link(url: string, caption = "") {
    const external = /^https?:\/\//i.test(url) && sources.has(url) && URL.canParse(url);
    const file = /^\/api\/assistant\/files\/[\w-]+$/.test(url) && files.has(url);
    if (!external && !file && !(role && allowedPage(role, url))) return caption;
    const label = !caption || caption === url ? url : external ? caption + " · " + url : caption;
    if (!links) return label;
    const key = links.length;
    links.push(external ? <a key={key} className="font-semibold text-brand underline" href={url} target="_blank" rel="noopener noreferrer">{label}</a>
      : <Link key={key} className="font-semibold text-brand underline" href={url}>{label}</Link>);
    return "\0" + key + "\0";
  }
  // Leave examples and mathematical brackets alone. Mark links before splitting lines and cells.
  return text.replaceAll("\0", "").split(/(\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]+\x60|\\\[[\s\S]*?\\\]|\\\(.+?\\\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g)
    .map((block, i) => i % 2 ? block : block
      .replace(/<\/?(?:a|button)\b[^>]*>/gi, "")
      .replace(/!?\[([^\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)|(?:https?:\/\/|www\.|sandbox:\/|\/api\/assistant\/files\/|(?<!\S)\/(?=[a-z]))[^\s<>)\]]+/gi,
        (match, caption, target) => {
          if (target !== undefined) return link(target, caption);
          const url = trimAddress(match);
          const value = link(url);
          return value ? value + match.slice(url.length) : match.startsWith("/") && !match.startsWith("/api/") ? match : "";
        })
      .replace(/^\s*\[([^\]\n]+)\]\s*$/gm, "$1")).join("");
}

export function Answer({ text, standalone = false, ...context }: { text: string; standalone?: boolean } & AnswerContext) {
  const links: ReactNode[] = [];
  const clean = answerText(text, context, links);
  if (!clean.trim()) return standalone ? <p>I couldn’t verify that link. Try asking for the details here.</p> : null;
  const lines = clean.split(/(\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$))/g).map((part, i) => i % 2 ? part : part
    .replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g, block => block.slice(2, -2)
      .replace(/\\(?:begin|end)\{(?:aligned|align\*?|gathered|split)\}/g, "").replace(/&(?=\s*=)/g, "")
      .split(/\\\\|\r?\n/).map(step => step.trim()).filter(Boolean).map(step => "\\[" + step + "\\]").join("\n")))
    .join("").split(/\r?\n/);
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      blocks.push(<pre key={i} tabIndex={0} aria-label="Code" className="max-h-[60vh] overflow-auto rounded-xl bg-surface-2 p-4 text-sm leading-6"><code>{code.join("\n")}</code></pre>);
      continue;
    }
    const item = line.match(list);
    if (line.includes("|") && lines[i + 1]?.includes("|") && cells(lines[i + 1]).every(c => /^:?-{3,}:?$/.test(c))) {
      const rows = [];
      i++;
      while (lines[i + 1]?.includes("|")) rows.push(cells(lines[++i]));
      blocks.push(<DataTable key={i} label="Answer" links={links} columns={cells(line)} rows={rows} />);
    } else if (item) {
      const ordered = /^\d/.test(item[1]);
      const items = [item[2]];
      let next;
      while ((next = lines[i + 1]?.match(list)) && /^\d/.test(next[1]) === ordered) {
        items.push(next[2]);
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={i} start={ordered ? parseInt(item[1]) : undefined} className={ordered ? "list-decimal pl-6" : "list-disc pl-6"}>
        {items.map((s, j) => <li key={j}>{inline(s, links)}</li>)}
      </List>);
    } else if (/^#{1,4} /.test(line)) {
      blocks.push(<h3 className="text-lg font-bold" key={i}>{inline(line.replace(/^#+ /, ""), links)}</h3>);
    } else {
      blocks.push(<p key={i}>{inline(line, links)}</p>);
    }
  }
  return <div className="min-w-0 space-y-2 leading-relaxed [overflow-wrap:anywhere]">{blocks}</div>;
}

export function FollowUps({ role, cards, suggestions, disabled, onPick }: {
  role: Role; cards: TurnCard[]; suggestions: string[]; disabled: boolean; onPick: (label: string, activity?: string) => void;
}) {
  return <div className="flex flex-wrap gap-2">{nextButtons(role, cards, suggestions).map(({ label, href }) =>
    href ? <Link key={label} className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface px-4 font-semibold" href={href}>{label}<ArrowUpRight size={16} /></Link> :
    <Button key={label} variant="secondary" className="h-auto min-h-11 whitespace-normal rounded-2xl py-2 text-left" disabled={disabled} onClick={() => onPick(label,
      label === "Make an Excel file" ? "Making the Excel file" : label === "Make a PDF" ? "Making the PDF" : undefined)}>{label}</Button>)}</div>;
}

export function CopyAnswer({ content, ...context }: { content: string } & AnswerContext) {
  const [label, setLabel] = useState("Copy");
  const text = answerText(content, context);
  if (!text.trim()) return null;
  async function copy() {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.append(input);
        try {
          input.select();
          if (!document.execCommand("copy")) throw new Error();
        } finally { input.remove(); }
      }
      setLabel("Copied");
    } catch { setLabel("Select the text to copy"); }
    setTimeout(() => setLabel("Copy"), 2000);
  }
  return <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted hover:text-foreground" onClick={copy}>
    <Copy size={15} aria-hidden /> {label}
  </button>;
}
