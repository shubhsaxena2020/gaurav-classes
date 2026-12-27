import Image from "next/image";
import { centre } from "./centre";
import { Chapters } from "./chapters";

export function Day() {
  const slots=centre.sampleDay;
  return (
    <section id="day" className="hold">
      <div className="frame">
        <header>
          <p className="caption"><i/>05 / 08 · Timetable</p>
          <h2>A day at the centre.</h2>
        </header>
        <div className="art" aria-hidden />
        <Chapters titles={slots.map(({title,live},i)=>
          <span key={title}><time>{centre.time(slots[i].hour)}</time>
            {title}{live && <strong> · Live</strong>} <small>Sample</small></span>)}
          stills={slots.map(({title,hour},i)=><div key={title} className="hour">
            <picture>
              <source media="(max-width:800px)" srcSet={"/site/phone-day-"+i+".webp"} />
              <Image alt="" unoptimized src={"/site/desktop-day-"+i+".webp"} width={1440} height={900}/>
            </picture>
            <span>{centre.time(hour)} · {title}</span></div>)} />
      </div>
    </section>
  );
}
