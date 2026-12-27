"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

export function MaterialReader({ id, title, picture, userId }: { id: string; title: string; picture: boolean; userId: string }) {
  const src = "/api/content/" + id + "/file?preview=1";
  const key = "gc.page." + userId + "." + id;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(1);
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof import("unpdf/pdfjs").getDocument>["promise"]>>();
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    if (picture) return;
    const abort = new AbortController();
    let destroy: (() => void) | undefined;
    async function open() {
      const [file, lib] = await Promise.all([fetch(src, { signal: abort.signal }), import("unpdf/pdfjs")]);
      if (!file.ok) throw Error();
      const data = await file.arrayBuffer();
      if (abort.signal.aborted) return;
      const task = lib.getDocument({ data, useSystemFonts: true, useWasm: false });
      destroy = () => { void task.destroy(); };
      const doc = await task.promise;
      if (abort.signal.aborted) return;
      try { setPage(Math.min(doc.numPages, Number(localStorage.getItem(key)) || 1)); } catch {}
      setPdf(doc);
    }
    open().catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => { abort.abort(); destroy?.(); };
  }, [picture, src, key]);

  useEffect(() => {
    if (!pdf) return;
    let stopped = false;
    let cancel: (() => void) | undefined;
    async function draw() {
      const p = await pdf!.getPage(page);
      const target = canvas.current;
      if (!target || stopped) return;
      const base = p.getViewport({ scale: 1 });
      const viewport = p.getViewport({ scale: Math.min(1550 / base.width, 2400 / base.height) });
      target.width = viewport.width;
      target.height = viewport.height;
      const render = p.render({ canvas: target, viewport });
      cancel = () => render.cancel();
      await render.promise;
      try { localStorage.setItem(key, String(page)); } catch {}
    }
    draw().catch(() => { if (!stopped) setFailed(true); });
    return () => { stopped = true; cancel?.(); };
  }, [pdf, page, key]);

  if (failed) return <p className="p-4" role="alert">Preview unavailable. <a className="font-bold text-brand underline" href={src} target="_blank" rel="noopener">Open the file</a></p>;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-1 border-b border-line p-2 text-sm">
      {pdf && <>
        <Button variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <span className="tabular" aria-live="polite">{page} of {pdf.numPages}</span>
        <Button variant="secondary" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>Next</Button>
      </>}
      {!pdf && !picture && <span role="status">Opening PDF…</span>}
      <Button variant="ghost" onClick={() => setZoom(!zoom)}>{zoom ? "Fit page" : "Zoom in"}</Button>
    </div>
    <div className="max-h-[68dvh] overflow-auto bg-white">
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, same-origin file */}
      {picture ? <img src={src} alt={title} className={zoom ? "w-[200%] max-w-none" : "w-full"} onError={() => setFailed(true)} /> :
        <canvas ref={canvas} aria-label={title} className={zoom ? "w-[200%] max-w-none" : "w-full"} />}
    </div>
  </>;
}
