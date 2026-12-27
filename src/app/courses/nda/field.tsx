"use client";

import { useState } from "react";
import s from "./field.module.css";

const markers = [60, 45, 30, 15];

export function Field() {
  const [distance, move] = useState<number>();
  const x = 325 - (distance ?? 0) * 5;
  const angle = distance && Math.atan(30 / distance) * 180 / Math.PI;
  return (
    <div className={s.field}>
      <svg viewBox="0 0 380 216" aria-hidden>
        <path fill="#abc664" d="M0 150 80 84l93 58 84-80 123 101v53H0Z" />
        <path fill="#60894b" d="m0 158 71-34 99 34 65-39 145 39v58H0Z" />
        <path d="M325 32h22v150h-22z" fill="#fff3d6" stroke="#243b21" strokeWidth="3" />
        <path d="M325 46h22" stroke="#243b21" strokeWidth="3" />
        <text x="273" y="25" fontSize="16" fontWeight="800" fill="#243b21">30 m</text>
        <path d="M0 182h380" stroke="#243b21" strokeWidth="4" />
        {distance && <path d={`M${x} 182 325 32V182Z`} fill="#ffce3066" stroke="#fff3d6" strokeWidth="3" />}
        {markers.map(d => <path key={d} d={`M${325 - d * 5} 167v29`} stroke={d === distance ? "#d72814" : "#243b21"} strokeWidth="6" />)}
      </svg>
      <div className={s.markers}>
        {markers.map(d => <button key={d} aria-pressed={distance === d} onClick={() => move(d)}>{d} m</button>)}
      </div>
      <p role="status">{angle ? distance === 30 ? "45°! The opposite and adjacent sides are both 30 m, so their ratio is 1. That’s tan 45°." :
        `About ${angle.toFixed(1)}°. Move ${angle < 45 ? "closer to" : "farther from"} the tower. At 45°, height and horizontal distance are equal.` :
        "Choose your distance from the tower to draw the sightline."}</p>
    </div>
  );
}
