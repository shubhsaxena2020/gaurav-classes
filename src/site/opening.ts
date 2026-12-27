import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, print, red, shadow, unit } from "./paper";
import { pencil } from "./pencil";

function alphabet() {
  const { ctx, map } = print(1024, 128);
  ctx.textAlign = "center";
  ctx.fillStyle = ctx.strokeStyle = red;
  ctx.lineWidth = 5;
  ctx.font = "bold 56px Arial";
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(64 + i * 128, 64, 49, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.fillText("ABCD"[i], 64 + i * 128, 84);
  }
  const sheen = ctx.createLinearGradient(535, 22, 614, 105);
  ["#17161c", "#535158", "#22222a", "#151519"].forEach((v, i) => sheen.addColorStop(i / 3, v));
  ctx.fillStyle = sheen;
  ctx.beginPath();
  ctx.arc(576, 64, 51, 0, 2 * Math.PI);
  ctx.fill();
  ctx.clip();
  for (let i = 0; i < 600; i++) {
    const x = 512 + Math.random() * 200;
    ctx.strokeStyle = i % 2 ? "#ffffff20" : "#0c0c1430";
    ctx.lineWidth = Math.random() * 2;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x - 90 + Math.random() * 12, 128);
    ctx.stroke();
  }
  return map;
}

const bend = "float curl(vec2 p){return .018 * sin(p.x * .84) + .004 * p.y * p.y;}";
const grain = "float grain(){return fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00583)))) - .5;}";

export function opening(section: HTMLElement, wake: () => void, signal: AbortSignal): Beat {
  const root = new T.Group(), sheet = new T.Group(), pen = pencil();
  const target = new T.Vector2(), point = new T.Vector2();
  const tip = { value: point };
  const zoom = { value: 0 };
  const card = new T.Mesh(new T.PlaneGeometry(64, 54, 80, 48), new T.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { tip, zoom },
    vertexShader: `varying vec2 p; ${bend}
      void main(){ p=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(p,curl(p)-.024,1.); }`,
    fragmentShader: `varying vec2 p; uniform vec2 tip; uniform float zoom; ${grain}
      void main(){
        vec2 d=p-tip;
        float s=clamp(dot(d,vec2(.93,.37)),0.,8.);
        float dist=length(d-vec2(.93,.37)*s);
        float shade=exp(-dist*dist/(.018+s*.29))*.48/(1.+s*.2);
        float rule=(1.-smoothstep(.012,.035,abs(mod(p.x+2.5,4.)-2.)))*step(p.y,4.69);
        float edge=smoothstep(-3.7,-1.,p.x+pow(zoom,3.)*32.);
        vec3 c=vec3(.99,.977,.952)+.014*sin(p.x*.84)+grain()*.047;
        float bar=step(.52,fract(p.x*3.))*step(5.16,p.y)*step(p.y,5.52)*smoothstep(-2.1,0.,p.x);
        float row=step(4.61,p.y)*step(p.y,4.69);
        c=mix(c,vec3(.86,.16,.24),max(max(bar,row),rule*.55)*(1.-zoom));
        float edgeY=1.-smoothstep(4.+zoom*3.,8.+zoom*9.,abs(p.y));
        gl_FragColor=vec4(c-shade*(1.-zoom),edge*edgeY); }`,
  }));
  sheet.add(card);
  const grid = new T.PlaneGeometry(.96, .96);
  const count = 64 * 52;
  const states = new T.InstancedBufferAttribute(new Float32Array(count * 2), 2);
  grid.setAttribute("marks", states);
  const material = new T.ShaderMaterial({
    uniforms: { atlas: { value: alphabet() }, zoom, tip },
    transparent: true, depthWrite: false,
    vertexShader: `attribute vec2 marks; varying vec2 v; varying vec2 m; varying vec2 p; varying float focus;
      uniform float zoom; ${bend}
      void main(){
        v=uv; m=marks; p=instanceMatrix[3].xy;
        focus=abs(p.y)*.68;
        vec3 pos=vec3(p,curl(p))+position;
        pos.z+=pow(zoom,5.)*.35*marks.y;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.);
      }`,
    fragmentShader: `uniform sampler2D atlas; uniform float zoom; uniform vec2 tip;
      varying vec2 v; varying vec2 m; varying vec2 p; varying float focus; ${grain}
      void main(){
        float blur=smoothstep(.35,5.,focus)*(1.-zoom);
        vec4 c=texture2D(atlas,vec2((v.x+mod(p.x+33.,4.))*.125,v.y),blur*3.3);
        vec4 graphite=texture2D(atlas,vec2((v.x+4.)*.125,v.y),blur*2.6);
        float fill=mix(m.x,m.y,smoothstep(.06,.69,zoom));
        float wet=exp(-length(tip-p)*1.7);
        graphite.rgb+=vec3(.075*wet*smoothstep(.33,.51,v.x+v.y*.27)*(1.-smoothstep(.51,.73,v.x+v.y*.27)));
        c=mix(c,graphite,smoothstep(0.,.08,fill-.77*distance(v,vec2(.5))));
        c.a*=smoothstep(-3.4,-.65,p.x+pow(zoom,3.)*30.)*(1.-smoothstep(3.+zoom*5.,5.3+zoom*12.,abs(p.y)));
        c.a*=mix(1.-blur*.82,.16,zoom*(1.-m.y));
        c.rgb+=grain()*.023;
        gl_FragColor=c;
        #include <colorspace_fragment>
      }`,
  });
  const marks = new T.InstancedMesh(grid, material, count);
  material.addEventListener("dispose", () => material.uniforms.atlas.value.dispose());
  const { ctx } = print(64, 52);
  ctx.font = "900 12px Arial";
  ctx.textAlign = "center";
  centre.name.toUpperCase().split(" ").forEach((word, i) => ctx.fillText(word, 32, 24 + i * 12, 55));
  const data = ctx.getImageData(0, 0, 64, 52).data;
  const matrix = new T.Matrix4();
  for (let i = 0; i < count; i++) {
    const x = i % 64 - 32, y = 26 - Math.floor(i / 64);
    marks.setMatrixAt(i, matrix.makeTranslation(x, y, 0));
    states.setXY(i, Number((x === 2 && y === -2) || (x === -1 && y === 2)), Number(data[i * 4 + 3] > 92));
  }
  marks.renderOrder = 1;
  sheet.add(marks);
  const contact = shadow(1.1, .75);
  contact.renderOrder = 2;
  sheet.add(contact);
  root.add(sheet, pen);
  const started = performance.now();
  section.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return;
    target.set(Math.max(-1.25, (event.clientX / innerWidth - .65) * 6), (.58 - event.clientY / innerHeight) * 4);
    wake();
  }, { signal });
  return {
    root,
    update(t, travel, phone, dt) {
      const age = (performance.now()-started)/1000;
      const lift = ease(t/.72);
      section.style.setProperty("--leave",String(ease(t/.34)));
      zoom.value = lift;
      point.lerp(target, 1 - Math.exp(-dt * 7));
      const a = 1 - ease(age / 1.07);
      sheet.position.set((-1.05 + lift) * (phone ? 2 : 1), (phone ? -1 : -1.56) * (1 - lift), 0);
      sheet.rotation.set(-1.03 + lift * 1.02, 0, .32 - lift * .32, "ZXY");
      const pixel=root.scale.x;
      const fit=Math.min(innerWidth/60,innerHeight/25)/pixel;
      sheet.scale.setScalar(T.MathUtils.lerp(1,fit,lift));
      sheet.position.x-=lift*root.position.x/pixel;
      sheet.position.y+=lift*(phone?innerHeight*.25/pixel:0);
      pen.visible=lift<.98;
      contact.position.set(point.x, point.y, .04);
      pen.position.set(point.x, point.y, .05).applyEuler(sheet.rotation).multiplyScalar(sheet.scale.x).add(sheet.position);
      contact.material.opacity = (1 - a) * (1 - lift);
      pen.position.y += a * 1.7 + lift * (phone ? .7 : 7);
      pen.position.x += lift * (phone ? 18 : 12);
      pen.position.z += a * .8;
      pen.rotation.set(.36 + point.x * .065, -.18, (phone ? .65 : .87) + a * .18 + point.y * .04 - lift * .55, "ZYX");
      pen.scale.setScalar((phone ? .85 : .79) * (1 - lift * .8));
      const index = (26 - Math.round(point.y)) * 64 + 32 + Math.round(point.x);
      const filling = age > .85 && t < .2 && states.getX(index) < 1;
      if (filling) {
        states.setX(index, unit(states.getX(index) + dt * 2.4));
        states.needsUpdate = true;
      }
      root.rotation.z = 0;
      return filling || age < 1.1 || point.distanceToSquared(target) > .00001;
    },
  };
}
