"use client";

import { ProjectCard } from "./assistant-project";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, Printer, TriangleAlert } from "lucide-react";
import { csvRows } from "@/lib/csv";
import type { ChartCard, FileCard, PaperCard, ReportCard, RichCard } from "@/server/ai/agent/events";
import type { Role } from "@/lib/permissions";
import { allowedPage } from "./assistant-buttons";
import { DocumentCard, fileId } from "./assistant-file";
import { exportReportAction, remakeFileAction } from "@/server/ai/agent/documents/action";
import { Button, Card, buttonClass } from "@/components/ui";
import { Chart, chartRows } from "./assistant-chart";
import { Answer, DataTable } from "./assistant-markdown";
import "./assistant-print.css";

export function reportCsv(report: ReportCard) {
  const rows: (string | number)[][] = [[report.title], [report.asOf], ...report.stats.map(s => [s.label, s.value])];
  if (report.subtitle) rows.splice(1, 0, [report.subtitle]);
  for (const section of report.sections) {
    rows.push([], [section.heading]);
    if (section.text) rows.push([section.text]);
    if (section.chart) {
      const c = section.chart;
      rows.push([c.title, ...c.series.map(s => s.name + " (" + c.unit + ")")], ...chartRows(c));
    }
    if (section.columns) rows.push(section.columns);
    if (section.rows) rows.push(...section.rows);
  }
  return csvRows(rows);
}

function download(report: ReportCard) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF", reportCsv(report)], { type: "text/csv;charset=utf-8" }));
  a.download = (report.title.replace(/[^\w-]+/g, "-").slice(0, 80) || "Report") + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Print only this card, outside the scroll container and any open modal.
function printCard(element: HTMLElement) {
  const sheet = element.cloneNode(true) as HTMLElement;
  sheet.classList.add("assistant-print", "print-sheet");
  sheet.querySelectorAll(".no-print").forEach(node => node.remove());
  sheet.querySelectorAll("details").forEach(node => { node.open = true; });
  document.body.appendChild(sheet);
  window.addEventListener("afterprint", () => sheet.remove(), { once: true });
  window.print();
}

function InsightRows({ label, columns, rows }: { label: string; columns?: string[]; rows: string[][] }) {
  const [all, setAll] = useState(false);
  return <>
    <DataTable label={label} columns={columns} rows={rows} limit={all ? undefined : 5} />
    <Button type="button" variant="secondary" className="no-print" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Show fewer" : "Show all " + rows.length}
    </Button>
  </>;
}

function Report({ report }: { report: ReportCard }) {
  return <div className="space-y-5" data-testid="assistant-report">
    <header>
      <h3 className="text-xl font-bold">{report.title}</h3>
      {report.subtitle && <p className="mt-1 text-sm text-muted">{report.subtitle}</p>}
    </header>
    {!!report.stats.length && <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
      {report.stats.map((s, i) => <div className="rounded-xl bg-surface-2 p-3" key={i}>
        <dt className="text-sm text-muted">{s.label}</dt>
        <dd className={'tabular mt-1 text-xl font-bold ' + (s.tone === "warn" ? "text-warn" : s.tone === "bad" ? "text-bad" : s.tone === "good" ? "text-ok" : "")}>{s.value}</dd>
      </div>)}
    </dl>}
    {report.sections.map((s, i) => {
      const content = <>
      {s.text && <Answer text={s.text} />}
      {s.chart && <Chart chart={s.chart} />}
      {s.rows && (report.source?.tool === "insights" && s.rows.length > 5 ? <InsightRows label={s.heading} columns={s.columns} rows={s.rows} /> : <DataTable label={s.heading} columns={s.columns} rows={s.rows} />)}
      </>;
      if (report.source?.tool === "person_report" && s.rows && report.sections.slice(0, i).filter(t => t.rows).length >= 2)
        return <details className="space-y-2 border-t border-line pt-4" key={i}>
          <summary className="cursor-pointer font-bold">{s.heading} ({s.rows.length})</summary>{content}
        </details>;
      return <section className="space-y-2 border-t border-line pt-4" key={i}>
        <h4 className="font-bold">{s.heading}</h4>{content}
      </section>;
    })}
  </div>;
}

const updated = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

const formats = { pdf: "PDF", xlsx: "Excel", docx: "Word", pptx: "PowerPoint" };
type ExportFormat = keyof typeof formats;

function FileButtons({ report, file, label }: { report?: ReportCard; file?: FileCard & { answerKey?: FileCard }; label?: string }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [ready, setReady] = useState(file);
  const [last, setLast] = useState<ExportFormat>();
  async function run(format?: ExportFormat) {
    setError("");
    setLast(format);
    setBusy(format ? "Making the " + formats[format] + " file" : expired ? "Making a new file" : "Downloading");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let current = ready;
      if (format || expired) {
        const result = await Promise.race([
          format && report?.source ? exportReportAction(report.source, format) : remakeFileAction(ready!.href.split("/").pop()!),
          new Promise<never>((_, reject) => { timer = setTimeout(reject, 60000); }),
        ]);
        if ("error" in result) { setError(result.error); return; }
        current = result.card;
        setReady(current);
        setExpired(false);
      }
      if (!current || !fileId(current.href)) throw new Error();
      const response = await fetch(current.href, { cache: "no-store", signal: AbortSignal.timeout(30000) });
      if (response.status === 404 && file) { setExpired(true); return; }
      if (!response.ok) throw new Error();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await response.blob());
      a.download = current.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch { setError("The file could not be downloaded. Please try again."); }
    finally { clearTimeout(timer); setBusy(""); }
  }
  return <div className="no-print min-w-0 space-y-2" aria-busy={!!busy}>
    {report && <details><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-brand">Export report</summary><div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      {(Object.keys(formats) as ExportFormat[]).map(f => <Button key={f} type="button" variant="secondary" className="min-h-11" disabled={!!busy} onClick={() => run(f)}>{formats[f]}</Button>)}
    </div></details>}
    {file && !error && <>
      {expired && <p className="text-sm" role="status">This file has expired.</p>}
      <Button type="button" className="min-h-11" disabled={!!busy} onClick={() => run()}><Download size={16} aria-hidden />{expired ? "Make it again" : label ?? (file.answerKey ? "Download paper" : "Download")}</Button>
    </>}
    {busy && <p role="status" className="text-sm text-muted">{busy}…</p>}
    {error && <div role="alert" className="text-sm text-bad"><p>{error}</p><Button variant="secondary" type="button" onClick={() => run(last)}>Retry</Button></div>}
    {report && ready && !busy && !error && <a className="block break-words text-sm underline" href={ready.href} download={ready.name}>Download {ready.name}</a>}
    {file?.answerKey && fileId(file.answerKey.href) && <FileButtons key={file.answerKey.href} file={file.answerKey} label="Download answer key" />}
  </div>;
}

function LiveCard({ initial }: { initial: ReportCard | ChartCard }) {
  const [card, setCard] = useState(initial);
  const [live, setLive] = useState(!!initial.source);
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!initial.source || !live) return;
    let visible = false;
    let request: AbortController | undefined;
    const refresh = async () => {
      if (!visible || document.hidden || request) return;
      request = new AbortController();
      try {
        const res = await fetch("/api/assistant/refresh", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: initial.source }),
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(18000)]),
        });
        const data = await res.json();
        if (!res.ok || data.card?.type !== initial.type) throw new Error();
        if (!request.signal.aborted) {
          setCard(data.card);
          setFailed(false);
        }
      } catch {
        if (!request.signal.aborted) setFailed(true);
      } finally {
        request = undefined;
      }
    };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    observer.observe(root.current!);
    const timer = setInterval(refresh, 20000);
    return () => {
      observer.disconnect();
      clearInterval(timer);
      request?.abort();
    };
  }, [initial, live]);

  const date = new Date(card.asOf);
  return <div ref={root} className="space-y-2 rounded-2xl border border-line bg-surface p-3 shadow-card sm:p-5">
    <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
      {initial.source && <button type="button" aria-pressed={live} aria-label="Live updates" onClick={() => setLive(!live)} className="no-print inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 font-bold hover:bg-surface-2">
        <span className={'size-2 rounded-full ' + (live && !failed ? "bg-ok" : "bg-muted")} />{live ? failed ? "Retrying" : "Live" : "Paused"}
      </button>}
      <time dateTime={card.asOf}>Updated {isNaN(date.getTime()) ? card.asOf : updated.format(date)}</time>
    </div>
    {card.type === "chart" ? <Chart chart={card} /> : <>
      <Report report={card} />
      <div className="no-print flex flex-wrap gap-2 border-t border-line pt-3">
        {card.source && <FileButtons report={card} />}
        <Button variant="secondary" onClick={() => printCard(root.current!)}><Printer size={16} aria-hidden /> Print / Save as PDF</Button>
        <Button variant="ghost" onClick={() => download(card)}><Download size={16} aria-hidden /> Download CSV</Button>
      </div>
    </>}
  </div>;
}

function Paper({ paper }: { paper: PaperCard }) {
  const [answers, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const questions = [...paper.questions].sort((a, b) => Number(!!b.flagged) - Number(!!a.flagged) || a.n - b.n);
  return <div ref={root} className="rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5" data-testid="assistant-paper">
    <p className="mb-1 text-sm font-semibold text-muted">Draft paper · {questions.length} questions · {paper.minutes} min · {paper.marks} marks</p>
    <h3 className="text-xl font-bold">{paper.title}</h3>
    <ol className="divide-y divide-line">
      {questions.map(q => <li key={q.n} className="space-y-2 py-4 print:break-inside-avoid">
        {q.flagged && <p className="flex items-start gap-2 rounded-lg bg-warn-tint p-2 text-sm font-semibold text-warn"><TriangleAlert className="size-4 shrink-0" aria-hidden /> Check this question · {q.flagged}</p>}
        <p className="text-sm font-bold text-muted">{["Question " + q.n, q.topic, q.level].filter(Boolean).join(" · ")}</p>
        <Answer text={q.body} />
        {!!q.options.length && <ol className="list-[upper-alpha] space-y-1 pl-6 text-sm">{q.options.map((o, j) => <li key={j}><Answer text={o} /></li>)}</ol>}
        {answers && (q.answer || q.solution) && <div className="rounded-lg bg-surface-2 p-3 text-sm">
          {q.answer && <p className="font-bold">Answer · {q.answer}</p>}
          {q.solution && <Answer text={q.solution} />}
        </div>}
      </li>)}
    </ol>
    <div className="no-print my-3 flex flex-wrap gap-2">
      {paper.href && <Link className={buttonClass()} href={paper.href}>Open and edit <ArrowUpRight size={16} aria-hidden /></Link>}
      {questions.some(q => q.answer || q.solution) && <Button variant="secondary" aria-pressed={answers} onClick={() => show(!answers)}>{answers ? "Hide answers" : "Show answers"}</Button>}
      <Button variant="ghost" onClick={() => printCard(root.current!)}><Printer size={16} aria-hidden /> Print</Button>
    </div>
  </div>;
}

export function RichResult({ card, role }: { card: RichCard; role: Role }) {
  if (card.type === "project") return <ProjectCard id={card.id} />;
  if (card.type === "paper") return allowedPage(role, card.href) ? <Paper paper={card} /> : null;
  if (card.type === "link") return <Card className="space-y-2 p-4">
    <h3 className="font-bold">{card.title}</h3>
    {card.text && <Answer text={card.text} />}
    {allowedPage(role, card.href) && <Link className={buttonClass("secondary")} href={card.href}>{card.label} <ArrowUpRight size={16} aria-hidden /></Link>}
  </Card>;
  if (card.type === "file") return <DocumentCard key={card.href} role={role} initial={card}
    download={file => <FileButtons key={file.href} file={file} />} />;
  if (card.type === "sources") return <Card className="space-y-2 p-4">
    <h3 className="font-bold">Sources</h3>
    <ol className="list-decimal space-y-1 pl-5 text-sm">{card.items.filter(s => /^https?:\/\//i.test(s.url)).map(s => <li key={s.url}><a className="block min-h-11 py-2 font-semibold underline [overflow-wrap:anywhere]" href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a><span className="block text-xs text-muted [overflow-wrap:anywhere]">{s.url}</span></li>)}</ol>
  </Card>;
  return <LiveCard initial={card} />;
}
