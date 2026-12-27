import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, ink, print, red } from "./paper";
import { pencil } from "./pencil";

const slots=centre.sampleDay;
const angle=(p:number)=>.22+p*(Math.PI-.44);

function dial() {
  const {ctx,map}=print(2048,2048);
  ctx.translate(1024,1024);
  ctx.strokeStyle=red;
  ctx.fillStyle=ink;
  ctx.textAlign="center";
  for(let i=0;i<=96;i++){
    ctx.save();
    ctx.rotate(angle(i/96));
    ctx.fillRect(628,-2,i%6?17:39,4);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0,0,612,.08,Math.PI-.08);
  ctx.lineWidth=3;
  ctx.stroke();
  slots.forEach(({hour,title},i)=>{
    const a=angle(i/(slots.length-1));
    ctx.save();
    ctx.translate(612*Math.cos(a),612*Math.sin(a));
    ctx.fillStyle="#fff9e9";
    ctx.beginPath();
    ctx.arc(0,0,48,0,Math.PI*2);
    ctx.fill();
    ctx.lineWidth=7;
    ctx.stroke();
    ctx.rotate((a-Math.PI/2)*.72);
    ctx.fillStyle=ink;
    ctx.font="bold 57px monospace";
    ctx.fillText(centre.time(hour),0,116);
    ctx.font="bold 41px Arial";
    ctx.fillText(title,0,165,345);
    ctx.restore();
  });
  return map;
}

function lamp(){
  const group=new T.Group();
  const paint=new T.MeshStandardMaterial({color:"#bb2028",roughness:.3});
  const arm=new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3([
    new T.Vector3(9,6,0),new T.Vector3(2.3,5,0),new T.Vector3(1,3,0),new T.Vector3(0,.52,0),
  ]),32,.076,10),paint);
  const shade=new T.Mesh(new T.CylinderGeometry(.34,1.08,1.26,48,1,true),paint);
  const bulb=new T.Mesh(new T.SphereGeometry(.42,24,16),new T.MeshBasicMaterial({color:"#fffbd8"}));
  bulb.position.y=-.54;
  const reflector=new T.Mesh(new T.CircleGeometry(1.07,48),new T.MeshBasicMaterial({color:"#ffcc64",side:T.DoubleSide}));
  reflector.position.y=-.625;
  reflector.rotation.x=Math.PI/2;
  group.add(arm,shade,reflector,bulb);
  group.rotation.set(-.34,0,-.63);
  return group;
}

export function day(section:HTMLElement,wake:()=>void,signal:AbortSignal):Beat {
  const root=new T.Group(), desk=new T.Group(), pen=pencil(), light=lamp();
  const uniforms={
    day:{value:0}, night:{value:0}, ray:{value:new T.Vector2()}, radius:{value:5},
    chosen:{value:new T.Vector2()}, face:{value:dial()},
  };
  const floor=new T.Mesh(new T.PlaneGeometry(92,36),new T.ShaderMaterial({
    uniforms, transparent:true, depthWrite:false,
    vertexShader:`varying vec2 p;
    void main(){p=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 p;
    uniform vec2 ray,chosen;
    uniform float day,night,radius;
    uniform sampler2D face;
    void main(){
      vec2 uv=p/radius;
      float grain=fract(dot(gl_FragCoord.xy,vec2(.753,.569)))*.035;
      vec3 sheet=vec3(.99,.962,.897)-grain;
      float r=length(fract(p/.64)-.5);
      float printMask=smoothstep(1.16,1.62,length(uv));
      float ring=1.-smoothstep(.018,.018+fwidth(r),abs(r-.293));
      sheet=mix(sheet,vec3(.78,.105,.14),ring*printMask*.47);
      vec4 arc=texture2D(face,uv*.29883+.5);
      sheet=mix(sheet,pow(arc.rgb,vec3(.455)),arc.a);
      float spot=length(uv-chosen);
      sheet=mix(sheet,vec3(.11,.115,.16),1.-smoothstep(.055,.065,spot));
      float noon=sin(day*3.14159);
      vec3 warmth=mix(vec3(1.,.79,.59),vec3(1.,.99,.99),noon);
      float pool=length((uv-vec2(-.91,-.2))*vec2(.88,1.));
      vec3 lamplight=mix(vec3(1.,.81,.45),vec3(.12,.19,.34),smoothstep(.32,1.46,pool));
      sheet*=mix(warmth,lamplight,night);
      float along=clamp(dot(p,ray),0.,radius*(1.51-.55*noon));
      float width=.056+.065*along;
      float d=length(p-ray*along);
      float shadow=exp(-d*d/(width*width))*.62/(1.+along*.145);
      sheet*=1.-shadow;
      float horizon=smoothstep(4.8,6.8,p.y);
      gl_FragColor=vec4(sheet,1.-horizon);
    }`,
  }));
  floor.material.addEventListener("dispose",()=>uniforms.face.value.dispose());
  pen.rotation.y=-Math.PI/2;
  desk.add(floor,pen);
  root.add(desk,light);
  const sun=new T.Mesh(new T.CircleGeometry(.46,64),new T.MeshBasicMaterial({color:"#fff5bc"}));
  const key=new T.DirectionalLight("#ffba62",2);
  root.add(sun,key,key.target);
  const rows=section.querySelectorAll("button");
  let selected=-1, cursor=0;
  section.addEventListener("pointermove",e=>{cursor=e.clientX/innerWidth-.5;wake()},{signal});
  return {root,update(p,travel,phone){
    const index=Math.round(p*(slots.length-1)), night=ease((p-.76)/.22);
    const a=angle(p), noon=Math.sin(Math.PI*p);
    const radius=phone?3.17:4.15;
    const selectedAngle=angle(index/(slots.length-1));
    uniforms.ray.value.set(Math.cos(a),-Math.sin(a));
    uniforms.day.value=p;
    uniforms.radius.value=radius;
    uniforms.night.value=night;
    uniforms.chosen.value.set(Math.cos(selectedAngle),-Math.sin(selectedAngle));
    desk.rotation.set((phone?-.91:-1.14)+noon*.04,0,cursor*.055+travel*.2,"ZXY");
    desk.position.y=phone?.36:.65;
    pen.scale.setScalar(phone?.60:.30);
    sun.position.set((p-.5)*(phone?7:12),(phone?5.7:2.95)+noon*1.23,-1);
    sun.scale.setScalar((1-night)*(1.3-noon*.55));
    key.position.set(-6*Math.cos(a),3+noon*5,-5*Math.sin(a));
    light.position.set(phone?3:4.65,2.3+(1-night)*9,.65);
    light.visible=night>0;
    section.style.setProperty("--sky",new T.Color("#9e3c27").lerp(new T.Color("#124e77"),noon).lerp(new T.Color("#091631"),night).getStyle());
    section.style.setProperty("--light",new T.Color("#ffcd86").lerp(new T.Color("#dbf3fa"),noon).lerp(new T.Color("#1e355b"),night).getStyle());
    if(selected!==index){
      selected=index;
      rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(i===index)));
    }
  }};
}
