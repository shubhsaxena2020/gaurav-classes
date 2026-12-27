import { centre } from "./centre";
import { Chapters } from "./chapters";

export function Maths() {
  return (
    <section id="maths" className="hold">
      <div className="frame">
        <header>
          <div>
            <p className="caption"><i/>03 / 08 · Maths with {centre.teacher}</p>
            <h2>Skip the squares.</h2>
          </div>
          <div className="example-time"><b>58s</b>Illustrative time</div>
        </header>
        <div className="art" aria-hidden />
        <footer>
          <p className="equation">[(856 + 167)² + (856 − 167)²] ÷ (856² + 167²) = 2</p>
          <Chapters titles={["The sum", "Long way", "Spot the pair", "Cancel", "Answer"]}
            stills={["(856 + 167)² + (856 − 167)²", "1,046,529 + 474,721", "(a + b)² + (a − b)²", "2(a² + b²)", "2"].map((top,i) =>
              <div key={top} className="fraction">{i===2 && <p className="note">a = 856, b = 167</p>}{top}
                {i<4 && <div>{["856² + 167²", "732,736 + 27,889", "a² + b²", "a² + b²"][i]}</div>}
              </div>)} />
        </footer>
      </div>
    </section>
  );
}
