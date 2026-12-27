"use client";

import { useState, type CSSProperties, type KeyboardEvent } from "react";
import { ArrowUpRight } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { buttonClass } from "@/components/ui";
import { countFeatures, labels, type areas, type State } from "@/lib/plan-features";

function Mark({ state }: { state: State }) {
  return <span className={"omr-mark " + state} aria-hidden="true" />;
}

const letter = (i: number) => String.fromCharCode(65 + i);

export function Sheet({ rows }: { rows: typeof areas }) {
  const [[row, col], select] = useState([0, 0]);
  const [mobile, setMobile] = useState(false);
  const counts = countFeatures(rows);
  const feature = rows[row].items[col];
  const width = Math.max(...rows.map(r => r.items.length));

  function move(e: KeyboardEvent<HTMLButtonElement>, r: number, c: number) {
    if (e.key === "ArrowDown") r++;
    else if (e.key === "ArrowUp") r--;
    else if (e.key === "ArrowRight") c++;
    else if (e.key === "ArrowLeft") c--;
    else return;
    e.preventDefault();
    r = (r + rows.length) % rows.length;
    const n = rows[r].items.length;
    c = (c + n) % n;
    document.getElementById(`omr-${r}-${c}`)?.focus();
  }

  const detail = (
    <div id="feature-detail" aria-live="polite" aria-atomic="true">
      <div className="flex items-center gap-2 text-sm font-semibold text-brand">
        <b className="rounded-md bg-brand-tint px-2 py-1">{letter(row)}{col + 1}</b>
        {rows[row].name} · {labels[feature.state]}
      </div>
      <h3 className="mt-4 text-2xl font-bold">{feature.name}</h3>
      <p className="mt-1">{feature.description}</p>
      <dl className="my-5 space-y-3">
        <div><dt>Who uses it</dt><dd>{feature.who}</dd></div>
        <div><dt>What’s missing</dt><dd>{feature.missing ?? "Nothing for this demo."}</dd></div>
      </dl>
      {feature.href ? <a href={feature.href} className={buttonClass("secondary")} target="_blank" rel="noopener">
        Open it <ArrowUpRight className="size-4" aria-hidden /></a> : <p className="text-sm text-muted">No screen yet.</p>}
      {feature.href === "/" && <p className="mt-2 text-sm text-muted">Use “Open link in private window” to stay signed in here.</p>}
      {feature.href === "/demo" && <p className="mt-2 text-sm text-muted">This opens the demo sign-in. Save your answers before switching roles.</p>}
    </div>
  );

  return <section aria-label="Feature progress" className="omr rounded-2xl border border-line bg-surface shadow-card">
    <div className="omr-key">
      <h2 className="text-lg font-bold">{counts.total} features</h2>
      {(Object.keys(labels) as State[]).map(s => <div key={s}>
        <Mark state={s} /><strong className="tabular-nums">{counts[s]}</strong><span>{labels[s]}</span>
      </div>)}
    </div>
    <div className="no-print omr-grid">
      <div className="omr-rows" style={{ "--omr-columns": width } as CSSProperties}>
        <div className="omr-row omr-guide" aria-hidden="true">
          <span>Area</span>{Array.from({ length: width }, (_, i) => <span key={i}>{i + 1}</span>)}
        </div>
        {rows.map((area, r) => <div key={area.name} className={"omr-row" + (r === row ? " current" : "")}>
          <span><b>{letter(r)}</b>{area.name}</span>
          {area.items.map((f, c) => <button type="button" id={`omr-${r}-${c}`} key={f.name}
            aria-label={`${letter(r)}${c + 1} · ${f.name} · ${labels[f.state]}`} title={f.name}
            aria-pressed={row === r && col === c} aria-controls="feature-detail"
            tabIndex={row === r && col === c ? 0 : -1} onKeyDown={e => move(e, r, c)}
            onFocus={() => select([r, c])} onClick={() => { select([r, c]); setMobile(window.matchMedia("(max-width: 880px)").matches); }}>
            <Mark state={f.state} />
          </button>)}
        </div>)}
      </div>
      <div className="omr-aside">
        {!mobile && detail}
        <p className="flex items-center gap-2 border-t border-line pt-3 text-sm text-muted">
          <kbd className="rounded border border-line bg-surface px-1.5">←</kbd>
          <kbd className="rounded border border-line bg-surface px-1.5">→</kbd>
          Use the arrow keys to move between circles.
        </p>
      </div>
    </div>
    <Dialog open={mobile} onClose={() => setMobile(false)} title="Feature details" side="bottom">{detail}</Dialog>
    <div className="plan-paper feature-list">
      {rows.map((area, i) => <section key={area.name}>
        <h3>{letter(i)} · {area.name}</h3>
        {area.items.map(f => <div key={f.name}><Mark state={f.state} /> {f.name}</div>)}
      </section>)}
    </div>
  </section>;
}
