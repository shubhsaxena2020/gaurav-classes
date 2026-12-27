"use client";

import Image from "next/image";
import { centre } from "./centre";
import { Chapters } from "./chapters";

export function System() {
  return (
    <section id="system" className="hold">
      <div className="frame">
        <header>
          <p className="caption"><i/>06 / 08 · Inside the app <small>Sample</small></p>
          <h2>Class in your pocket.</h2>
          <a className="under" href="/login">Sign in ↗</a>
        </header>
        <div className="art" aria-hidden />
        <Chapters positions={centre.screens.map(s=>s.at)}
          titles={centre.screens.map(({title})=>title)}
          stills={centre.screens.map(({key,title})=>
            <picture key={key}>
              <source media="(max-width:800px)" srcSet={centre.screen(key,true)} />
              <Image unoptimized src={centre.screen(key,false)} width={1280} height={800}
                alt={title+" with sample data"} onError={event=>{
                  const image=event.currentTarget;
                  image.parentElement?.querySelector("source")?.remove();
                  if(!image.src.endsWith("/site/home-wide.webp")) image.src="/site/home-wide.webp";
                }} />
            </picture>)} />
      </div>
    </section>
  );
}
