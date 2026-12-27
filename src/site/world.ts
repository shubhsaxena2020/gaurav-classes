import * as T from "three";
import { admission } from "./admission";
import { opening } from "./opening";
import { teacher } from "./teacher";
import { system } from "./system";
import { day } from "./day";
import { round } from "./round";
import { maths } from "./maths";
import { exams } from "./exams";
import { type Beat, ease, unit } from "./paper";

const stations = [opening, exams, maths, round, day, system, teacher, admission];

export function start(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { alpha: true, stencil: true, antialias: false, powerPreference: "high-performance" });
  if (!gl) return;
  const renderer = new T.WebGLRenderer({ canvas, context: gl, alpha: true, stencil: true, antialias: false });
  const world = new T.Scene();
  // One stencil aperture separates the two depth ranges without a second colour buffer.
  const mask=new T.Scene();
  const plane=new T.OrthographicCamera(-1,1,1,-1,0,2);
  plane.position.z=1;
  const aperture=new T.Mesh(new T.CircleGeometry(1,128),new T.MeshBasicMaterial({
    colorWrite:false,depthTest:false,depthWrite:false,stencilWrite:true,stencilRef:1,
    stencilFunc:T.AlwaysStencilFunc,stencilZPass:T.ReplaceStencilOp,
  }));
  const windowMask=new T.Mesh(new T.PlaneGeometry(2,2),aperture.material);
  mask.add(aperture,windowMask);
  const lip=new T.Scene();
  const graphite=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
    uniforms:{opening:{value:0},width:{value:0}},
    depthWrite:false,depthTest:false,transparent:true,
    vertexShader:`varying vec2 v;
      void main(){v=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 v;
      uniform float opening,width;
      void main(){
        float r=length(v);
        if(r>1. || r<opening)discard;
        float edge=(r-opening)/max(.0001,width);
        float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00583))));
        float scratch=sin(530.*v.x+361.*v.y)*.035;
        float light=.125+dot(v,vec2(-.06,.09))+scratch+grain*.07;
        gl_FragColor=vec4(vec3(.86,.91,1.)*light,1.-smoothstep(.91,1.,edge));
      }`,
  }));
  lip.add(graphite);
  renderer.autoClear=false;
  const camera = new T.PerspectiveCamera(28, 1, 25, 20000);
  const sun = new T.DirectionalLight(0xffebd2, 2.15);
  sun.position.set(-4, 7, 6);
  const rim = new T.DirectionalLight(0xddebff, 1.3);
  rim.position.set(4, 2, -3);
  const daylight=new T.DirectionalLight("#ffba62",0);
  world.add(new T.HemisphereLight(0xfffdf6, 0xffe3df, 1.86), sun, rim, daylight);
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
    return {factory,section,art,beat:null as Beat|null,materials:new Set<T.Material>(),
      top:0,hold:0,x:0,y:0,h:0,scale:1,incoming:false};
  });
  function prepare(view:typeof views[number]){
    if(view.beat)return view.beat;
    const {factory,section,materials}=view;
    const beat=factory(section,wake,signal.signal,daylight);
    world.add(beat.root);
    beat.root.visible=false;
    beat.root.scale.setScalar(view.scale);
    beat.root.traverse(object=>{
      if(object instanceof T.Mesh || object instanceof T.Points){
        for(const m of [object.material].flat()) materials.add(m);
      }
    });
    view.beat=beat;
    return beat;
  }
  // Compile offscreen materials and upload print textures between frames, ahead of the first scroll.
  let pending=1;
  function warm(){
    if(signal.signal.aborted || pending>=views.length)return;
    const view=views[pending++];
    if(!view.beat){
      const beat=prepare(view);
      renderer.compile(beat.root,camera,world);
      for(const material of view.materials){
        if(material instanceof T.ShaderMaterial){
          for(const {value} of Object.values(material.uniforms)){
            if(value instanceof T.CanvasTexture)renderer.initTexture(value);
          }
        }else if("map" in material && material.map instanceof T.CanvasTexture)renderer.initTexture(material.map);
      }
    }
    schedule();
  }
  function schedule(){
    if("requestIdleCallback" in window)requestIdleCallback(warm,{timeout:350});
    else setTimeout(warm,80);
  }
  let focal=0;
  function resize() {
    const w = innerWidth, h = innerHeight;
    phone = matchMedia("(max-width:800px), (max-aspect-ratio:4/5)").matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, phone ? 1.4 : 1.1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    focal = h / (2 * Math.tan(camera.fov * Math.PI / 360));
    camera.updateProjectionMatrix();
    for (const view of views) {
      const { art, section, beat } = view;
      const rect = art.getBoundingClientRect();
      const box = art.parentElement!.getBoundingClientRect();
      view.top = section.getBoundingClientRect().top + scrollY;
      view.h = box.height;
      view.hold = section.offsetHeight - box.height;
      view.y = rect.top + rect.height / 2 - box.top;
      view.x = rect.left + rect.width / 2 - w / 2;
      view.scale=Math.min(rect.width, rect.height) / 10;
      beat?.root.scale.setScalar(view.scale);
    }
    wake();
  }
  function draw(now: number) {
    frame = 0;
    const dt = Math.min(.05, (now - previous) / 1000);
    previous = now;
    const w=innerWidth,h=innerHeight;
    const index=Math.max(0,views.findLastIndex(v=>v.top<=scrollY+.5));
    const from=views[index], next=views[index+1];
    const moving=next?unit(1-(next.top-scrollY)/Math.min(h,from.h)):0;
    const dive=ease(moving/.79);
    const radius=Math.hypot(w,h)*.56*ease((moving-.22)/.56);
    const screen=index===5;
    const lift=index===4 || index===6;
    const reveal=ease((moving-.17)/.63);
    const shift=Math.min(w/60,h/25);
    // Aim at the bowl of the G, a roll-number bubble, the stroke of the 2, then the dial.
    const aimX=index===0?-23*shift:index===2?w*.025:from.x;
    const aimY=index===0?6*shift:h/2-from.y-(index===1?from.scale*1.2*(phone?1.5:1):0);
    const x=aimX*(1-dive), y=aimY*(1-dive);
    const zoom=1-.86*dive;
    const panX=aimX-x*zoom, panY=aimY-y*zoom;
    camera.position.set(panX,-scrollY+panY,focal*zoom);
    renderer.clear();
    let clip="none";
    if(moving>0){
      aperture.visible=!screen && !lift;
      windowMask.visible=!aperture.visible;
      const rx=screen?reveal:1, ry=screen?unit(reveal*2.1):reveal;
      windowMask.scale.set(rx,ry,1);
      windowMask.position.y=lift?ry-1:0;
      clip=screen?"inset("+(1-ry)*50+"% "+(1-rx)*50+"%)":lift?"inset("+(1-ry)*100+"% 0 0)":
        "circle("+radius+"px at "+(w/2+x)+"px "+(h/2-y)+"px)";
      aperture.scale.set(radius*2/w,radius*2/h,1);
      aperture.position.set(x*2/w,y*2/h,0);
      renderer.render(mask,plane);
    }
    daylight.intensity=index===4?2*(1-dive):index===3?2*dive:0;
    for(const view of views){
      const {section,materials}=view;
      const incoming=view===next && moving>0;
      const active=view===from || incoming;
      if(!active){
        if(view.beat?.root.visible){
          view.beat.root.visible=false;
          section.removeAttribute("data-on");
        }
        continue;
      }
      const beat=prepare(view);
      if(!section.hasAttribute("data-on"))section.setAttribute("data-on","");
      if(view.incoming!==incoming || !beat.root.visible){
        for(const material of materials){
          material.stencilWrite=true;
          material.stencilWriteMask=0;
          material.stencilFunc=T.EqualStencilFunc;
          material.stencilRef=incoming?1:0;
        }
        view.incoming=incoming;
      }
      beat.root.visible=true;
      const progress=incoming?0:unit((scrollY-view.top)/Math.max(1,view.hold));
      const travel=incoming?moving-1:moving;
      const extra=Math.min(0,h-view.h)*(incoming?0:progress);
      const position=beat.root.position;
      position.set(view.x,h/2-view.y-scrollY+extra,0);
      if(incoming){
        position.x+=camera.position.x+(index===0?x*(1-moving):0);
        position.y+=panY;
        position.z=camera.position.z-focal*(1+.88*ease(1-moving));
      }
      section.style.setProperty("--mask",incoming?clip:"none");
      section.style.setProperty("--travel",String(travel));
      if(beat.update(progress,incoming?travel:0,phone,dt))wake();
    }
    renderer.render(world,camera);
    if(!screen && !lift && moving>.085 && moving<.8){
      const rim=(index===0?.094:.023)*Math.min(w,h)*ease((moving-.085)/.18);
      const size=radius+rim;
      graphite.material.uniforms.opening.value=radius/size;
      graphite.material.uniforms.width.value=rim/size;
      graphite.scale.set(size*2/w,size*2/h,1);
      graphite.position.copy(aperture.position);
      renderer.render(lip,plane);
    }
    if(!canvas.hasAttribute("data-ready")){
      canvas.dataset.ready="";
      performance.mark("omr-ready");
      schedule();
    }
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
    for(const {section} of views){
      section.removeAttribute("data-on");
      for(const prop of ["--zoom","--travel","--mask","--leave"])section.style.removeProperty(prop);
    }
    world.traverse((obj) => {
      if (obj instanceof T.Mesh || obj instanceof T.Points) {
        obj.geometry.dispose();
        for (const material of [obj.material].flat()) {
          material.map?.dispose();
          material.dispose();
        }
        if (obj instanceof T.InstancedMesh) obj.dispose();
      }
    });
    windowMask.geometry.dispose();
    aperture.geometry.dispose(); aperture.material.dispose();
    graphite.geometry.dispose(); graphite.material.dispose();
    renderer.dispose();
  }
  return stop;
}
