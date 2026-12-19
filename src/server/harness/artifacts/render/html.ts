/** HTML print preview. Every string is escaped; no script, no external resources, no event attributes. Served only under a sandbox CSP. */
import type { Audience, DocSpec } from "../docspec";
import { cellText, chartRows, forAudience, questionLines } from "./common";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const para = (s: string) => esc(s).replace(/\n/g, "<br>");
const table = (cols: string[], rows: string[][]) => `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

export function renderHtml(input: DocSpec, audience: Audience, marking: string): Buffer {
  const spec = forAudience(input, audience);
  let q = 0;
  const body = spec.blocks
    .map((b) => {
      switch (b.type) {
        case "heading": return `<h${b.level + 1}>${esc(b.text)}</h${b.level + 1}>`;
        case "paragraph": return `<p>${para(b.text)}</p>`;
        case "list": return `<${b.ordered ? "ol" : "ul"}>${b.items.map((i) => `<li>${esc(i)}</li>`).join("")}</${b.ordered ? "ol" : "ul"}>`;
        case "table": return (b.caption ? `<h4>${esc(b.caption)}</h4>` : "") + table(b.columns, b.rows.map((r) => r.map(cellText)));
        case "question": return `<div class="q">${questionLines(b, (q += 1), audience).map((l) => `<p>${para(l.trim())}</p>`).join("")}</div>`;
        case "math": return `<pre>${esc(b.latex)}</pre>`;
        case "image": return `<p>[Image: ${esc(b.alt)}]</p>`;
        case "chart": { const c = chartRows(b); return `<h4>${esc(b.title)}</h4>${table(c.columns, c.rows)}`; }
        case "page_break": return `<div style="break-after:page"></div>`;
      }
    })
    .join("\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(spec.title)}</title><style>body{font:14px/1.4 sans-serif;margin:24px;max-width:780px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:3px 6px;text-align:left}.q{margin:8px 0}pre{background:#f4f4f6;padding:6px}footer{color:#666;font-size:11px;margin-top:24px}</style></head><body>${spec.header ? `<small>${esc(spec.header)}</small>` : ""}<h1>${esc(spec.title)}</h1>${spec.subtitle ? `<h3>${esc(spec.subtitle)}</h3>` : ""}${body}<footer>${esc(marking)}${spec.footer || spec.confidentiality ? `<br>${esc([spec.footer, spec.confidentiality].filter(Boolean).join(" | "))}` : ""}</footer></body></html>`;
  return Buffer.from(html, "utf8");
}
