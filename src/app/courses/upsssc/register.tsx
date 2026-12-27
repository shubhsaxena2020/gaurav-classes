"use client";

import { useState } from "react";
import s from "./register.module.css";

const desks = [
  { name: "A", total: 24, cleared: 18 },
  { name: "B", total: 30, cleared: 21 },
  { name: "C", total: 20, cleared: 16 },
];

export function Register() {
  const [desk, pick] = useState<(typeof desks)[number]>();
  return (
    <div className={s.register}>
      <div className={s.head}><span>Desk</span><span>Received</span><span>Cleared</span></div>
      {desks.map(row => (
        <button key={row.name} aria-pressed={row === desk} onClick={() => pick(row)}>
          <strong>{row.name}</strong><span>{row.total}</span><span>{row.cleared}</span>
          <i style={{ width: desk === row ? row.cleared / row.total * 100 + "%" : 0 }} />
        </button>
      ))}
      <p role="status">{desk ? <>
        <strong>{desk.name === "C" ? "Correct! " : ""}{desk.cleared} ÷ {desk.total} × 100 = {desk.cleared / desk.total * 100}%.</strong>{" "}
        {desk.name === "C" ? "C leads at 80%, ahead of A at 75% and B at 70%." : "Another desk cleared a bigger share. Compare the fractions."}
      </> : "For each desk, divide the number cleared by the number received."}</p>
    </div>
  );
}
