"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { centre } from "./centre";

export function Admission() {
  const [name,setName]=useState("");
  const router=useRouter();
  const pending=useRef<MutationObserver|null>(null);
  function register(){
    pending.current?.disconnect();
    // Keep the draft in this document only. The existing form owns validation and submission.
    const draft=name.trim();
    if(draft){
      const observer=new MutationObserver(()=>{
        if(location.pathname==="/")return;
        if(location.pathname!=="/register")return observer.disconnect();
        const field=document.querySelector<HTMLInputElement>('form:has(input[name="branchId"]) input[name="name"]');
        if(!field)return;
        observer.disconnect();
        if(!field.value)field.defaultValue=draft;
      });
      pending.current=observer;
      observer.observe(document.body,{childList:true,subtree:true});
    }
    router.push("/register");
  }
  return <section id="admission" className="hold">
    <div className="frame">
      <header>
        <p className="caption"><i/>08 / 08 · Admission</p>
        <h2>One last <em>blank.</em></h2>
      </header>
      <div className="art" aria-hidden>
        <div className="still pass">
          <strong>{centre.name} ★ {centre.city}</strong>
          <span>Sample admit card · Demo class</span>
          <b>{name || "Your name"}</b>
        </div>
      </div>
      <form action="/register" onSubmit={event=>{event.preventDefault();register()}}>
        <label htmlFor="candidate">Student name</label>
        <div className="entry">
          <input id="candidate" autoComplete="name" maxLength={80} placeholder="Write your name" value={name} onChange={e=>setName(e.target.value)}/>
          <button className="action">Request admission <span aria-hidden>↗</span></button>
        </div>
        <p className="note">You’ll review your details on the next page.</p>
      </form>
      <footer>
        <a href="#start" className="imprint">{centre.name}</a>
        <span>{centre.city}</span>
        {centre.phones.map(n=><a key={n} href={"tel:"+n}>{n}</a>)}
        <a className="under" href="/login">Sign in</a>
      </footer>
    </div>
  </section>;
}
