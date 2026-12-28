import type { ReactNode } from "react";

function formula(value: string) {
  const symbols: Record<string, string> = { times: "×", div: "÷", cdot: "·", pm: "±", pi: "π", leq: "≤", geq: "≥", approx: "≈", "%": "%" };
  let plain = value.replace(/\\(?:[ ,;:]|qquad\b|quad\b)/g, " ").replace(/\\!/g, "").replace(/\\(?:text|mathrm|mathbf)\{([^{}]*)\}/g, "$1");
  for (let depth = 0; depth < 8 && /\\(?:[dt]?frac|sqrt)/.test(plain); depth++) {
    plain = plain.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1) / ($2)").replace(/\\sqrt\{([^{}]+)\}/g, "√($1)");
  }
  return plain.replace(/\\(times|div|cdot|pm|pi|leq|geq|approx|%)/g, (_, key) => symbols[key])
    .split(/(\^(?:\{[^{}]+\}|\d+)|_(?:\{[^{}]+\}|\d+))/g)
    .map((part, i) => {
      if (!(i % 2)) return part;
      const power = part.slice(1).replace(/[{}]/g, "");
      return part.startsWith("^") ? <sup key={i}>{power}</sup> : <sub key={i}>{power}</sub>;
    });
}

// Keep input as React text. No HTML parser, external images or model-supplied links.
function inline(line: string): ReactNode {
  return line.split(/(\*\*[^*]+\*\*|\$\$[^$]+\$\$|\$[^$]+\$|\\\(.+?\\\)|\\\[.+?\\\]|[a-zA-Z0-9]+\^\d+)/g).map((part, i) => {
    if (!(i % 2)) return part;
    if (part.startsWith("**")) return <strong key={i}>{inline(part.slice(2, -2))}</strong>;
    const n = part.startsWith("$$") || part.startsWith("\\") ? 2 : part.startsWith("$") ? 1 : 0;
    return <span key={i} className="font-serif text-[1.08em]">{formula(n ? part.slice(n, -n) : part)}</span>;
  });
}

export function DataTable({ columns, rows, label, limit }: { limit?: number; columns?: string[]; rows: string[][]; label: string }) {
  return <div className="@container max-h-[60vh] overflow-auto rounded-xl border border-line print:max-h-none print:overflow-visible">
    {(columns?.length ?? 0) >= 5 && <p className="no-print sticky left-0 hidden px-3 py-1.5 text-xs text-muted @max-[25rem]:block">Swipe left for more columns</p>}
    <table aria-label={label} className="tabular w-full text-left text-sm [overflow-wrap:normal] print:[overflow-wrap:anywhere]">
      {columns?.length ? <thead className="sticky top-0 bg-surface-2 text-muted"><tr>
        {columns.map((cell, i) => <th className="min-w-20 px-3 py-2 font-semibold print:min-w-0" scope="col" key={i}>{inline(cell)}</th>)}
      </tr></thead> : null}
      <tbody className="divide-y divide-line">
        {rows.map((row, i) => <tr key={i} className={limit && i >= limit ? "hidden print:table-row" : undefined}>{row.map((cell, j) => <td className="px-3 py-2 align-top" key={j}>{inline(String(cell))}</td>)}</tr>)}
      </tbody>
    </table>
  </div>;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(s => s.trim());
const list = /^\s*([-*+]|\d+[.)])\s+(.+)/;

// Navigation comes from checked cards. Keep factual captions, never model-written targets.
export function answerText(text: string) {
  return text.split(/(\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$))/g).map((block, i) => i % 2 ? block : block
    .replace(/!?\[([^\]\n]*)\]\s*(?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])/g, "$1")
    .replace(/<\/?(?:a|button)\b[^>]*>|(?:https?:\/\/|www\.|sandbox:\/|\/api\/assistant\/files\/)[^\s<>]+/gi, "")
    .replace(/^\s*(?:[-*+>]\s+)?(?:#{1,4}\s*)?[*_\x60\[]*(?:click|tap|open|view|download|join|press)\b[^:\n.!?]{0,140}[.!]?$/gim, "")
    .replace(/^\s*\[([^\]\n]+)\]\s*$/gm, "$1")).join("");
}

export function Answer({ text, standalone = false }: { text: string; standalone?: boolean }) {
  const clean = answerText(text);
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
      blocks.push(<pre key={i} className="max-h-[60vh] overflow-auto rounded-xl bg-surface-2 p-4 text-sm leading-6"><code>{code.join("\n")}</code></pre>);
      continue;
    }
    const item = line.match(list);
    if (line.includes("|") && lines[i + 1]?.includes("|") && cells(lines[i + 1]).every(c => /^:?-{3,}:?$/.test(c))) {
      const rows = [];
      i++;
      while (lines[i + 1]?.includes("|")) rows.push(cells(lines[++i]));
      blocks.push(<DataTable key={i} label="Answer" columns={cells(line)} rows={rows} />);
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
        {items.map((s, j) => <li key={j}>{inline(s)}</li>)}
      </List>);
    } else if (/^#{1,4} /.test(line)) {
      blocks.push(<h3 className="text-lg font-bold" key={i}>{inline(line.replace(/^#+ /, ""))}</h3>);
    } else {
      blocks.push(<p key={i}>{inline(line)}</p>);
    }
  }
  return <div className="min-w-0 space-y-2 leading-relaxed [overflow-wrap:anywhere]">{blocks}</div>;
}
