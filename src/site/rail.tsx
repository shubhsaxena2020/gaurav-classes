"use client";

import { useEffect, useState } from "react";
import { centre } from "./centre";

const stops=[
  ["start","Start"],["exams","Exams"],["maths","The shortcut"],["round","Sixty seconds"],
  ["day","Timetable"],["system","Student app"],["teacher",centre.teacher],["admission","Admission"],
];

export function Rail(){
  const [current,setCurrent]=useState(0);
  useEffect(()=>{
    const sections=stops.map(([id])=>document.getElementById(id)!);
    let tops:number[]=[];
    function read(){
      setCurrent(Math.max(0,tops.findLastIndex(top=>scrollY+innerHeight*.5>=top)));
    }
    const observer=new ResizeObserver(()=>{
      tops=sections.map(s=>s.offsetTop);
      read();
    });
    sections.forEach(s=>observer.observe(s));
    window.addEventListener("scroll",read,{passive:true});
    return ()=>{observer.disconnect();window.removeEventListener("scroll",read)};
  },[]);
  return <nav className="rail" aria-label="Jump to scene">
    {stops.map(([id,name],i)=><a key={id} href={"#"+id} aria-label={name}
      aria-current={i===current?"step":undefined} data-filled={i<=current}
      onClick={event=>{
        if(event.ctrlKey || event.metaKey || event.shiftKey)return;
        event.preventDefault();
        const section=document.getElementById(id)!;
        const offset=id==="teacher"?.45:id==="admission"?1:0;
        section.tabIndex=-1;
        section.focus({preventScroll:true});
        window.scrollTo({top:section.offsetTop+offset*(section.offsetHeight-section.firstElementChild!.clientHeight),
          behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
      }}><span>{name}</span></a>)}
  </nav>;
}
