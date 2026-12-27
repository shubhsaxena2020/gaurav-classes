"use client";

import { useState } from "react";
import s from "./platform.module.css";

export function Platform() {
  const [seconds, setTime] = useState(0);
  const distance = seconds * 15;
  return (
    <div className={s.panel}>
      <svg viewBox="0 0 520 218" aria-hidden>
        <rect width="520" height="218" fill="#a7d9ee" />
        <circle cx="439" cy="47" r="31" fill="#ffce30" />
        <path d="M0 88 80 42l88 57L300 35l90 64 130-34v80H0Z" fill="#66b79b" />
        <path d="M0 131h520v87H0Z" fill="#87b449" />
        <path d="M0 150h520" stroke="#273b51" strokeWidth="8" />
        <path d="M140 68h180v26H140Z" fill="#d72814" />
        <path d="M154 93v52m152-52v52" stroke="#fff3d6" strokeWidth="7" />
        <path d="M140 39v154M320 39v154" stroke="#133970" strokeWidth="2" strokeDasharray="6 3" />
        <text x="230" y="87" textAnchor="middle" fontWeight="800" fontSize="19" fill="white">PLATFORM</text>
        <g transform={`translate(${20 + distance} 102)`}>
          <path d="M0 0h104l16 21v16H0Z" fill="#17467c" />
          <path d="M0 26h120" stroke="#ffce30" strokeWidth="5" />
          <path d="M5 6h25v13H5Zm36 0h25v13H41Zm37 0h25l10 13H78Z" fill="#f9efce" />
          {[13, 41, 80, 107].map(x => <circle key={x} cx={x} cy="39" r="7" fill="#1e2832" />)}
        </g>
        <path d="M140 166h180v34H140z" fill="#fff3d6" />
        <text x="230" y="190" textAnchor="middle" fontSize="20" fontWeight="800" fill="#133970">← 180 m →</text>
      </svg>
      <label>Elapsed time <strong>{seconds} s</strong>
        <input type="range" min={0} max={24} aria-label="Elapsed time in seconds" value={seconds} onChange={e => setTime(+e.target.value)} />
      </label>
      <p role="status">{seconds === 20 ? "Exactly! The train covers 180 + 120 = 300 m. At 15 m/s, that takes 20 seconds." :
        seconds === 0 ? "Watch the back of the train as you move the clock." :
        `The nose has travelled ${distance} m. The tail is ${Math.abs(distance - 300)} m ${seconds < 20 ? "short of" : "past"} the far end.`}</p>
    </div>
  );
}
