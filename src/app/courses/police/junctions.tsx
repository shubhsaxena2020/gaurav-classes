"use client";

import { useState } from "react";
import { ArrowUp, MapPin } from "lucide-react";
import s from "./junctions.module.css";

export function Junctions() {
  const [point, mark] = useState("");
  return (
    <div className={s.map}>
      <strong><ArrowUp /> North</strong>
      <div className={s.streets}>
        {["A", "B", "C", "D"].map(row => [1, 2, 3, 4, 5].map(n => {
          const id = row + n;
          const start = id === "D1";
          return (
            <button key={id} aria-pressed={point === id} onClick={() => mark(id)}
              aria-label={start ? "Start, D1" : id}>
              {start ? "Start" : id}
              {id === point && <MapPin aria-hidden />}
            </button>
          );
        }))}
      </div>
      <p role="status">{point === "C4" ? "C4 is right. D1 to B1 is north. The first right takes you east to B4, then south to C4." :
        point ? `You chose ${point}. Start at D1. After two blocks north you’re at B1, facing up. Which way is your right?` : "Each gap is one block. North is up the map. Start is D1."}</p>
    </div>
  );
}
