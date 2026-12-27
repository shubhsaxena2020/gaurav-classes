import Image from "next/image";
import { centre } from "./centre";
import { Chapters } from "./chapters";

export function System() {
  return (
    <section id="system" className="hold">
      <div className="frame">
        <div className="copy">
          <p className="caption"><i/>06 / 08 · Inside the app <small>Sample</small></p>
          <h2>Beyond <em>the desk.</em></h2>
          <Chapters titles={centre.screens.map(([key,name],i)=>
            <span key={key}><b>0{i+1}</b> {name}</span>)}
            stills={centre.screens.map(([key,name])=><Image key={key} unoptimized src={`/site/${key}-wide.webp`} width={1280} height={800} alt={name+" with sample data"} />)} />
          <a className="under" href="/login">Sign in to your account ↗</a>
        </div>
        <div className="art" aria-hidden />
      </div>
    </section>
  );
}
