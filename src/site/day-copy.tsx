import { centre } from "./centre";
import { Chapters } from "./chapters";

export function Day() {
  const times = centre.sampleDay.map(({hour}) => (hour % 12 || 12) + (hour<12 ? " AM" : " PM"));
  return (
    <section id="day" className="hold">
      <div className="frame">
        <div className="copy">
          <p className="caption"><i/>05 / 08 · Timetable <small>Sample</small></p>
          <h2>A day at <br/><em>the centre.</em></h2>
          <Chapters titles={centre.sampleDay.map(({title,live},i)=>
            <span key={title}><time>{times[i]}</time>{title}{live && <small>Live</small>}</span>)}
            stills={times.map(t=><div key={t} className="counter">{t}</div>)} />
        </div>
        <div className="art" aria-hidden />
      </div>
    </section>
  );
}
