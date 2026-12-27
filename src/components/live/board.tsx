"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Circle, Eraser, Minus, Pencil, Square, Type, Undo2 } from "lucide-react";
import { inks, type Stroke } from "@/lib/live";
import { Button, Input } from "@/components/ui";

const buttons = [
  ["pen", Pencil, "Pen"], ["eraser", Eraser, "Eraser"], ["line", Minus, "Line"],
  ["rectangle", Square, "Rectangle"], ["circle", Circle, "Circle"], ["text", Type, "Text"],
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

export function Board({ staff, strokes, send }: { staff: boolean; strokes: Stroke[]; send: (s: Stroke) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const active = useRef<Stroke | null>(null);
  const [tool, setTool] = useState<Stroke["tool"]>("pen");
  const [ink, setInk] = useState<Stroke["ink"]>(inks[0]);
  const [text, setText] = useState("");
  const { page, items } = useMemo(() => {
    const page = strokes.at(-1)?.page ?? 1;
    const items: Stroke[] = [];
    for (const s of strokes) {
      if (s.page !== page || s.tool === "page") continue;
      if (s.tool === "undo") items.pop();
      else items.push(s);
    }
    return { page, items };
  }, [strokes]);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1200, 675);
    items.forEach(s => draw(ctx, s));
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
    {staff && <div className="flex flex-wrap items-center gap-1 border-b border-line p-2">
      {buttons.map(([key, Icon, title]) => <Button type="button" key={key} size="sm" title={title} aria-label={title} aria-pressed={tool === key}
        variant={tool === key ? "primary" : "ghost"} onClick={() => setTool(key)}><Icon className="size-4" /></Button>)}
      <Button type="button" variant="ghost" size="sm" aria-label="Undo" disabled={!items.length} onClick={() => send({ tool: "undo", ink, page, points: [0, 0] })}><Undo2 className="size-4" /></Button>
      {inks.map((c, i) => <button key={c} type="button" aria-label={["Black", "Red", "Green", "Blue"][i]} aria-pressed={ink === c} className="grid size-9 place-items-center rounded-full" onClick={() => { setInk(c); if (tool === "eraser") setTool("pen"); }}>
        <span className="size-5 rounded-full" style={{ background: c, outline: c === ink ? "2px solid var(--foreground)" : "", outlineOffset: 3 }} />
      </button>)}
      {tool === "text" && <div className="w-full">
        <Input aria-label="Board text" value={text} maxLength={150} onChange={e => setText(e.target.value)} placeholder="Type here, then tap the board" />
        {Array.from("π√²³×÷±≤≥≠θ∞∑").map(char => <button className="size-9 text-lg" key={char} onClick={() => setText(t => (t + char).slice(0, 150))}>{char}</button>)}
      </div>}
    </div>}
    <div className="relative">
      <canvas ref={canvas} width={1200} height={675} className="block w-full" aria-label="Live whiteboard" data-strokes={items.length} />
      {staff && <canvas ref={overlay} className="absolute inset-0 w-full touch-none cursor-crosshair" width={1200} height={675} aria-label="Draw on board"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0 || (tool === "text" && !text.trim())) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          active.current = { tool, ink, page, points: point(e), text: tool === "text" ? text : undefined };
        }}
        onPointerMove={e => paint(e)} onPointerUp={e => paint(e, true)}
        onPointerCancel={() => { active.current = null; overlay.current?.getContext("2d")?.clearRect(0, 0, 1200, 675); }} />}
    </div>
    <div className="flex items-center justify-between border-t border-line px-3 py-2 text-sm">
      <strong>Page {page}</strong>
      {staff && <div className="flex gap-1">{[-1, 1].map(n => <Button key={n} variant="secondary" size="sm" disabled={page + n < 1 || page + n > 100}
        onClick={() => send({ tool: "page", page: page + n, ink, points: [0, 0] })}>{n < 0 ? "Previous" : "Next page"}</Button>)}</div>}
    </div>
  </div>;
}
