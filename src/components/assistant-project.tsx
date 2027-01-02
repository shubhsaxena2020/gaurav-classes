"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { Card } from "./ui";

type Status = {
  title: string;
  status: string;
  version: number;
  cost?: string;
  estimate?: number;
  error?: string;
  parts: { title: string; state: string; batch: number }[];
  output?: { pages: number; checked: number; names: string[] };
};
const downloads: Record<string, string> = {
  "book.pdf": "Download PDF",
  "print.pdf": "Print with bleed",
  "solutions.pdf": "Solutions",
  "revision.pdf": "Revision sheet",
  "report.pdf": "Checking report",
  "book.docx": "Word",
  "solutions.docx": "Solutions (Word)",
  "solutions.epub": "Solutions (EPUB)",
  "book.epub": "EPUB",
};

export function ProjectCard({ id }: { id: string }) {
  const [job, setJob] = useState<Status>(),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0);
  const url = "/api/assistant/projects?id=" + id;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw Error();
        const data: Status = await response.json();
        if (controller.signal.aborted) return;
        setJob(data);
        setError("");
        if (data.status === "running") timer = setTimeout(poll, 6000);
      } catch {
        if (!controller.signal.aborted) setError("Could not refresh this project.");
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, refresh]);
  async function change(action: string, part?: number) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, part }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error);
        return;
      }
      setJob(data);
      setRefresh((v) => v + 1);
    } catch {
      setError("Could not update this project.");
    }
  }
  const done = job?.parts.filter((p) => p.state === "done").length ?? 0;
  const button = "rounded-md border px-3 py-1.5 font-semibold hover:bg-black/5";
  return (
    <Card className="space-y-3 p-4 text-sm">
      {error && (
        <p role="alert">
          {error}{" "}
          <button className={button} onClick={() => setRefresh((v) => v + 1)}>
            Refresh
          </button>
        </p>
      )}
      {job ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">
              {job.title} · v{job.version}
            </h3>
            <span className="capitalize">{job.status}</span>
          </div>
          <progress
            aria-label="Completed parts"
            className="w-full accent-teal-700"
            value={done}
            max={job.parts.length || 1}
          />
          <p aria-live="polite">
            {job.output
              ? job.output.pages + " pages · " + job.output.checked + " answers checked"
              : job.error ||
                (job.status === "running"
                  ? done === job.parts.length && done
                    ? "Checking exports"
                    : job.estimate
                      ? "About " + job.estimate + " min left, based on completed calls"
                      : "Estimating time remaining"
                  : "Progress saved")}
          </p>
          {!!job.parts.length && (
            <details open={!job.output}>
              <summary className="cursor-pointer">
                Outline · {done} of {job.parts.length} parts complete
              </summary>
              <ol className="mt-2 space-y-2">
                {job.parts.map((p, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-1">
                    <span>
                      {p.title}
                      {p.batch > 1 ? " · Set " + p.batch : ""}
                    </span>
                    <span className="capitalize">{p.state}</span>
                    {(job.status === "failed" || job.status === "stopped") && p.state !== "done" && (
                      <button className={button} onClick={() => change("retry", i)}>
                        Retry part
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {job.output ? (
            <>
              <div className="flex gap-3">
                {job.output.names
                  .filter((f) => f.endsWith(".svg"))
                  .map((f, i) => (
                    <Image
                      unoptimized
                      key={f}
                      alt={i ? "Inside page preview" : "First page preview"}
                      width={155}
                      height={220}
                      className="max-w-[45%] rounded border shadow-sm"
                      src={url + "&file=" + f}
                    />
                  ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <a className={button} target="_blank" rel="noopener" href={url + "&file=book.pdf"}>
                  Open
                </a>
                {job.output.names
                  .filter((f) => downloads[f])
                  .map((f) => (
                    <a key={f} className={button} href={url + "&file=" + f + "&download=1"}>
                      {downloads[f]}
                    </a>
                  ))}
              </div>
            </>
          ) : (
            <button className={button} onClick={() => change(job.status === "running" ? "stop" : "resume")}>
              {job.status === "running" ? "Stop" : "Resume"}
            </button>
          )}
          {job.cost && <p className="text-xs text-muted">{job.cost}</p>}
        </>
      ) : (
        !error && "Loading project…"
      )}
    </Card>
  );
}
