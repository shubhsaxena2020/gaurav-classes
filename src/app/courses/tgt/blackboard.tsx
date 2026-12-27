"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import s from "./blackboard.module.css";

export function Blackboard() {
  const [line, choose] = useState(-1);
  const solved = line === 1;
  return (
    <div className={s.board}>
      <div>
        {["2(x + 3) = 14", "2x + 3 = 14", "2x = 11", "x = 5.5"].map((step, i) =>
          <button key={step} onClick={() => choose(i)} aria-pressed={line === i} disabled={solved}>
            <span>{step}</span>
            {solved && i > 0 && <strong>{["", "2x + 6 = 14", "2x = 8", "x = 4"][i]}</strong>}
          </button>
        )}
      </div>
      <p role="status">{solved ? "You found it! Multiply both terms inside the brackets by 2. Substituting 4 gives 2 × 7 = 14." :
        line === -1 ? "Tap the first line that changes the meaning of the equation." :
        line === 0 ? "That’s the original equation. Look at how the pupil opened the brackets." :
        "Go back a step. That calculation follows from the line above, but an earlier error changed the equation."}</p>
      {solved && <button onClick={() => choose(-1)} className={s.reset}><RotateCcw size={18} /> Try again</button>}
    </div>
  );
}
