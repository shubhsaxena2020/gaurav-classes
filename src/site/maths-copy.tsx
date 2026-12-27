"use client";

import { centre } from "./centre";

export function Maths() {
  return (
    <section id="maths" className="hold">
      <div className="frame">
        <div className="copy">
          <p className="caption"><i/>03 / 08 · Maths with {centre.teacher}</p>
          <h2>Make <em>a hundred.</em></h2>
          <p>Before you add, look for pairs. Which number goes with 18?</p>
          <div className="steps">
            {["18 + 27 + 73 + 82", "(18 + 82) + (27 + 73)", "100 + 100 = 200"].map((line,i) => (
              <button key={line} onClick={e=>{
                const section = e.currentTarget.closest("section")!;
                const height = section.offsetHeight - section.firstElementChild!.clientHeight;
                if (height > 5) window.scrollTo({top:section.offsetTop + i * height / 2, behavior:"smooth"});
                else section.querySelector(".sum")!.textContent = line;
              }}><b>0{i+1}</b>{line}</button>
            ))}
          </div>
          <p className="note"><small>Sample</small> 58 s to 6 s illustrates the shortcut.</p>
        </div>
        <div className="art" aria-hidden><div className="still sum">18 + 82<br/>27 + 73<hr/>200</div></div>
      </div>
    </section>
  );
}
