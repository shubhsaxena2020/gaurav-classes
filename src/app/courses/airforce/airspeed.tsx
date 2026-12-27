"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import s from "./airspeed.module.css";

export function Airspeed() {
  const [thrust, setThrust] = useState(4000);
  const acceleration = (thrust - 2000) / 2000;
  return (
    <div className={s.instruments}>
      <svg viewBox="0 0 360 158" aria-hidden>
        <path d="M48 145a132 132 0 0 1 264 0" fill="none" stroke="#95cee9" strokeWidth="12" strokeDasharray="2 8.4" />
        <path d="M180 145 177 41l6 0Z" fill="#ffce30" transform={`rotate(${acceleration * 36 - 90} 180 145)`} />
        <circle cx="180" cy="145" r="10" fill="#ffce30" />
        <path d="M214 36 223 9" stroke="#fff3d6" strokeWidth="6" />
        <g fontSize="16" fontWeight="800" fill="#fff3d6"><text x="60" y="149">0</text><text x="285" y="149">5</text><text x="223" y="57">3</text></g>
      </svg>
      <div className={s.dial}>
        <button disabled={thrust === 2000} onClick={() => setThrust(thrust - 1000)} aria-label="Reduce thrust"><Minus /></button>
        <strong>{thrust.toLocaleString("en-IN")} N</strong>
        <button disabled={thrust === 12000} onClick={() => setThrust(thrust + 1000)} aria-label="Increase thrust"><Plus /></button>
      </div>
      <p role="status">{acceleration === 3 ? "On target! 8,000 N minus 2,000 N of drag gives 6,000 N. Divide by 2,000 kg to get 3 m/s²." :
        `Acceleration is ${acceleration} m/s². ${acceleration < 3 ? "Increase" : "Reduce"} thrust. Subtract drag before dividing by mass.`}</p>
    </div>
  );
}
