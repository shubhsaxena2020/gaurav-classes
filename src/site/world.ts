import * as T from "three";
import { admission } from "./admission";
import { opening } from "./opening";
import { teacher } from "./teacher";
import { system } from "./system";
import { day } from "./day";
import { round } from "./round";
import { maths } from "./maths";
import { exams } from "./exams";
import { unit } from "./paper";

const stations = [opening, exams, maths, round, day, system, teacher, admission];

export function start(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "high-performance" });
  if (!gl) return;
  const renderer = new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  const world = new T.Scene();
  const camera = new T.PerspectiveCamera(28, 1, 1, 20000);
  const sun = new T.DirectionalLight(0xffebd2, 2.15);
  sun.position.set(-4, 7, 6);
  const rim = new T.DirectionalLight(0xddebff, 1.3);
  rim.position.set(4, 2, -3);
  world.add(new T.HemisphereLight(0xfffdf6, 0xffe3df, 1.86), sun, rim);
  const signal = new AbortController();
  const options = { passive: true, signal: signal.signal };
  let frame = 0, previous = 0, phone = false;

  function wake() {
    if (!frame && !signal.signal.aborted) frame = requestAnimationFrame(draw);
  }
  const sections = Array.from(canvas.parentElement!.querySelectorAll("section"));
  const views = stations.map((factory, i) => {
    const section = sections[i];
    const art = section.querySelector<HTMLElement>(".art")!;
    const beat = factory(section, wake, signal.signal);
    world.add(beat.root);
    return { beat, section, art, top: 0, hold: 0, y: 0, h: 0 };
  });
  function resize() {
    const w = innerWidth, h = innerHeight;
    phone = matchMedia("(max-width:800px), (max-aspect-ratio:4/5)").matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, phone ? 1.6 : 1.25));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.position.z = h / (2 * Math.tan(camera.fov * Math.PI / 360));
    camera.updateProjectionMatrix();
    for (const view of views) {
      const { art, section, beat } = view;
      const rect = art.getBoundingClientRect();
      const box = art.parentElement!.getBoundingClientRect();
      view.top = section.getBoundingClientRect().top + scrollY;
      view.h = box.height;
      view.hold = section.offsetHeight - box.height;
      view.y = rect.top + rect.height / 2 - box.top;
      beat.root.position.x = rect.left + rect.width / 2 - w / 2;
      beat.root.scale.setScalar(Math.min(rect.width, rect.height) / 10);
    }
    wake();
  }
  function draw(now: number) {
    frame = 0;
    const dt = Math.min(.05, (now - previous) / 1000);
    previous = now;
    camera.position.y = -scrollY;
    for (const { beat, top, hold, y, h } of views) {
      const distance = scrollY - top;
      const progress = unit(distance / Math.max(1, hold));
      const travel = (distance - progress * hold) / h;
      beat.root.visible = travel > -1.1 && travel < 1.1;
      if (!beat.root.visible) continue;
      beat.root.position.y = innerHeight / 2 - top - y - progress * hold;
      if (beat.update(progress, travel, phone, dt)) wake();
    }
    renderer.render(world, camera);
    canvas.dataset.ready = "";
  }
  const observer = new ResizeObserver(resize);
  for (const view of views) {
    observer.observe(view.art);
    observer.observe(view.section);
  }
  window.addEventListener("scroll", wake, options);
  window.addEventListener("resize", resize, options);
  canvas.addEventListener("webglcontextlost", stop, options);
  resize();
  function stop() {
    signal.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    delete canvas.dataset.ready;
    world.traverse((obj) => {
      if (obj instanceof T.Mesh) {
        obj.geometry.dispose();
        for (const material of [obj.material].flat()) {
          material.map?.dispose();
          material.dispose();
        }
        if (obj instanceof T.InstancedMesh) obj.dispose();
      }
    });
    renderer.dispose();
  }
  return stop;
}
