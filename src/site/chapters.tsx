"use client";

import { type ReactNode, useState } from "react";

// In the still version the same buttons select an illustration without moving the page.
export function Chapters({ titles, stills, positions }: { titles: ReactNode[]; stills: ReactNode[]; positions?: number[] }) {
  const [index, setIndex] = useState(0);
  return <>
    <div className="steps">
      {titles.map((title,i)=>
        <button key={i} aria-pressed={index===i} onClick={e=>{
          const section=e.currentTarget.closest("section")!;
          const hold=section.offsetHeight-section.firstElementChild!.clientHeight;
          if(hold>5) window.scrollTo({top:section.offsetTop+hold*(positions?.[i] ?? i/(titles.length-1)),behavior:"smooth"});
          else setIndex(i);
        }}>{title}</button>)}
    </div>
    <div className="still">{stills[index]}</div>
  </>;
}
