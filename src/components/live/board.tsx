"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Circle, Eraser, Grid2X2, Minus, Pencil, Pointer, Square, Trash2, Type, Undo2 } from "lucide-react";
import { boardPage, inks, type BoardMark, type Stroke } from "@/lib/live";
import { Button, Input } from "@/components/ui";

const buttons = [
  ["pen", Pencil, "Pen"], ["eraser", Eraser, "Eraser"], ["line", Minus, "Line"],
  ["rectangle", Square, "Rectangle"], ["circle", Circle, "Circle"], ["text", Type, "Text"],
  ["laser", Pointer, "Laser pointer"],
] as const;

function draw(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  const { points: p, tool, ink } = stroke;
  const [x, y] = p;
  const dx = p[p.length - 2] - x, dy = p[p.length - 1] - y;
  ctx.strokeStyle = ctx.fillStyle = tool === "eraser" ? "#fff" : ink;
  ctx.lineWidth = tool === "eraser" ? 34 : 4;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  if (tool === "text") {
    ctx.font = "500 44px system-ui, sans-serif";
    ctx.fillText(stroke.text ?? "", x, Math.max(y, 46), 1200 - x);
  } else if (tool === "rectangle") ctx.rect(x, y, dx, dy);
  else if (tool === "circle") ctx.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(x, y);
    if (tool === "line") ctx.lineTo(x + dx, y + dy);
    else {
      ctx.lineTo(x + 0.1, y);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    }
  }
  ctx.stroke();
}

export function Board({ staff, strokes, userId, laser, send, cameraOff }: { staff: boolean; strokes: BoardMark[]; userId: string; laser?: Stroke; send: (s: Stroke) => void; cameraOff: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const active = useRef<Stroke | null>(null);
  const [tool, setTool] = useState<Stroke["tool"]>("pen");
  const [ink, setInk] = useState<Stroke["ink"]>(inks[0]);
  const [text, setText] = useState("");
  const lastPoint = useRef(0);
  const [dot, setDot] = useState<Stroke>();
  const { page, grid, items } = useMemo(() => boardPage(strokes), [strokes]);
  const pointer = dot ?? laser;
  useEffect(() => {
    if (!dot) return;
    const timer = setTimeout(() => setDot(undefined), 1600);
    return () => clearTimeout(timer);
  }, [dot]);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.clearRect(0, 0, 1200, 675);
    for (const s of items) {
      ctx.globalCompositeOperation = s.tool === "eraser" ? "destination-out" : "source-over";
      draw(ctx, s);
    }
    overlay.current?.getContext("2d")?.clearRect(0, 0, 1200, 675);
  }, [items]);
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return [Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * 1200),
      Math.round(Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)) * 675)];
  }
  function paint(e: PointerEvent<HTMLCanvasElement>, finish = false) {
    const s = active.current;
    if (!s || !e.isPrimary || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const p = point(e);
    if (s.tool === "laser") {
      const mark = { ...s, points: p };
      setDot(mark);
      if (finish || Date.now() - lastPoint.current > 300) { send(mark); lastPoint.current = Date.now(); }
      if (finish) active.current = null;
      return;
    }
    if (s.tool === "pen" || s.tool === "eraser") {
      if (s.points.length < 4000) s.points.push(...p);
    } else if (s.tool !== "text") s.points.splice(2, 2, ...p);
    const ctx = e.currentTarget.getContext("2d")!;
    ctx.clearRect(0, 0, 1200, 675);
    draw(ctx, s);
    if (finish || s.points.length === 4000) {
      send(s);
      active.current = finish ? null : { ...s, points: p };
    }
  }
  return <div>
    {staff && <div className="flex flex-wrap items-center gap-1 border-b border-line p-2 max-sm:justify-center max-sm:[&>button]:size-9 max-sm:[&>button]:px-0">
      {buttons.map(([key, Icon, title]) => <Button type="button" key={key} size="sm" title={title} aria-label={title} aria-pressed={tool === key}
        variant={tool === key ? "primary" : "ghost"} onClick={() => setTool(key)}><Icon className="size-4" /></Button>)}
      <Button type="button" variant="ghost" size="sm" title="Undo my last mark" aria-label="Undo" disabled={!items.some(m => m.author === userId)} onClick={() => send({ tool: "undo", ink, page, points: [0, 0] })}><Undo2 className="size-4" /></Button>
      {inks.map((c, i) => <button key={c} type="button" aria-label={["Black", "Red", "Green", "Blue"][i]} aria-pressed={ink === c} className="grid size-9 place-items-center rounded-full" onClick={() => { setInk(c); if (tool === "eraser") setTool("pen"); }}>
        <span className="size-5 rounded-full" style={{ background: c, outline: c === ink ? "2px solid var(--foreground)" : "", outlineOffset: 3 }} />
      </button>)}
      {tool === "text" && <div className="w-full">
        <Input aria-label="Board text" value={text} maxLength={150} onChange={e => setText(e.target.value)} placeholder="Type here, then tap the board" />
        <Button type="button" size="sm" disabled={!text.trim()} onClick={() => send({ tool: "text", ink, page, text, points: [60, 80] })}>
          Place text at top left
        </Button>
        {Array.from("π√²³×÷±≤≥≠θ∞∑").map(char => <button className="size-9 text-lg" key={char} onClick={() => setText(t => (t + char).slice(0, 150))}>{char}</button>)}
      </div>}
    </div>}
    <div className="relative bg-white" data-paper={grid ? "squared" : "plain"} style={grid ? {
      backgroundImage: "linear-gradient(#ccdaee 1px,transparent 1px),linear-gradient(90deg,#ccdaee 1px,transparent 1px)", backgroundSize: "3.125% 5.55556%",
    } : undefined}>
      <canvas ref={canvas} width={1200} height={675} className="block w-full" aria-label="Live whiteboard" data-strokes={items.length} />
      <div role="log" aria-label="Whiteboard text" className="sr-only">
        {items.filter(s => s.tool === "text").map((s, i) => <p key={i}>{s.text}</p>)}
      </div>
      {pointer?.page === page && <span aria-label="Laser spot" className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-600 ring-4 ring-red-500/30" style={{ left: pointer.points[0] / 12 + "%", top: pointer.points[1] / 6.75 + "%" }} />}
      {staff && <canvas ref={overlay} className="absolute inset-0 w-full touch-none cursor-crosshair" width={1200} height={675} aria-label="Draw on board"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0 || (tool === "text" && !text.trim())) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          active.current = { tool, ink, page, points: point(e), text: tool === "text" ? text : undefined };
        }}
        onPointerMove={e => paint(e)} onPointerUp={e => paint(e, true)}
        onPointerCancel={() => { active.current = null; overlay.current?.getContext("2d")?.clearRect(0, 0, 1200, 675); }} />}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1 border-t border-line px-3 py-2 text-sm">
      <strong>Page {page}</strong>
      {cameraOff && <span className="text-muted">Teacher camera is off</span>}
      {staff && <div className="flex gap-1">
        <Button size="sm" variant="ghost" aria-label={grid ? "Plain paper" : "Squared paper"} className="max-sm:size-9 max-sm:px-0" aria-pressed={grid} onClick={() => send({ tool: grid ? "plain" : "grid", page, ink, points: [0, 0] })}><Grid2X2 className="size-4" /><span className="max-sm:hidden">{grid ? "Plain paper" : "Squared paper"}</span></Button>
        <Button size="sm" variant="ghost" className="max-sm:size-9 max-sm:px-0" aria-label="Clear page" disabled={!items.length} onClick={() => { if (confirm("Clear drawings by everyone on this page?")) send({ tool: "clear", page, ink, points: [0, 0] }); }}><Trash2 className="size-4" /><span className="max-sm:hidden">Clear page</span></Button>
      </div>}
      {staff && <div className="flex gap-1">{[-1, 1].map(n => <Button key={n} variant="secondary" className="max-sm:px-2" size="sm" disabled={page + n < 1 || page + n > 100}
        onClick={() => send({ tool: "page", page: page + n, ink, points: [0, 0] })}>{n < 0 ? "Previous" : "Next page"}</Button>)}</div>}
    </div>
  </div>;
}
