import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease } from "./paper";

export function teacher(section:HTMLElement,wake:()=>void,signal:AbortSignal):Beat {
  const root=new T.Group();
  const columns=146, rows=168;
  const field=new T.InstancedBufferGeometry();
  const plane=new T.PlaneGeometry(1,1);
  field.index=plane.index;
  field.setAttribute("position",plane.attributes.position);
  field.setAttribute("uv",plane.attributes.uv);
  field.instanceCount=columns*rows;
  const coords=new T.InstancedBufferAttribute(new Float32Array(columns*rows*2),2);
  for(let i=0;i<columns*rows;i++) coords.setXY(i,(i%columns+.5)/columns,(Math.floor(i/columns)+.5)/rows);
  field.setAttribute("cell",coords);
  const image=new T.TextureLoader().load(centre.portrait,()=>{
    if(signal.aborted) return;
    section.dataset.printed="";
    wake();
  });
  const uniforms={image:{value:image},settle:{value:0},pointer:{value:new T.Vector2(-1,-1)},pulse:{value:0}};
  const dots=new T.Mesh(field,new T.ShaderMaterial({
    uniforms, transparent:true, depthWrite:false,
    vertexShader:`attribute vec2 cell;
    uniform sampler2D image;
    uniform float settle,pulse;
    uniform vec2 pointer;
    varying vec2 v;
    varying float tone;
    void main(){
      v=uv-.5;
      float seed=fract(43758.54*sin(dot(cell,vec2(132.,481.))));
      float free=1.-smoothstep(.0,.73,settle-.27*seed);
      vec2 pos=(cell-.5)*vec2(8.69,10.);
      vec2 d=cell-pointer;
      float r=length(d);
      float wave=exp(-25.*r*r)*sin(42.*r-9.*pulse)*pulse;
      vec3 center=vec3(pos+wave*d*1.5,wave*.55);
      center+=free*vec3((cell.x-1.)*8.+seed*1.4,-4.+cell.y*3.+seed*2.,seed*8.-6.);
      tone=1.-smoothstep(.035,.95,texture2D(image,cell).r);
      // Share exact cell boundaries even when a row falls on pixel centres.
      vec2 stepSize=vec2(8.69,10.)/vec2(${columns}.,${rows}.);
      vec2 corner=(floor(cell*vec2(${columns}.,${rows}.))+uv)*stepSize-vec2(4.345,5.);
      center.xy=(center.xy-pos)+corner+position.xy*free*.075;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(center,1.);
    }`,
    fragmentShader:`varying vec2 v; varying float tone;
      void main(){
        float d=length(v);
        float aa=max(fwidth(v.x)*.6,.035);
        float edge=1.-smoothstep(.4-aa,.4+aa,abs(d-.43)+.36);
        float fill=1.-smoothstep(-aa,aa,d-.57*sqrt(tone));
        vec3 c=mix(vec3(.85,.11,.17),vec3(.38,.01,.06),tone);
        gl_FragColor=vec4(c,mix(max(edge*.22,fill*smoothstep(.0,.15,tone)),.05+.9*tone,.82*smoothstep(.18,.32,aa)));
      }`,
  }));
  dots.frustumCulled=false;
  dots.material.addEventListener("dispose",()=>image.dispose());
  root.add(dots);
  const area=section.querySelector<HTMLElement>(".art")!;
  area.addEventListener("pointermove",event=>{
    const box=area.getBoundingClientRect();
    const size=Math.min(box.width,box.height);
    uniforms.pointer.value.set(.5+(event.clientX-box.left-box.width/2)/(size*.869),.5-(event.clientY-box.top-box.height/2)/size);
    uniforms.pulse.value=1;
    wake();
  },{signal});
  signal.addEventListener("abort",()=>{delete section.dataset.printed});
  return {root,update(p,travel,phone,dt){
    dots.visible=!!image.image;
    uniforms.settle.value=ease((p+.71+Math.min(travel,0))/.89);
    uniforms.pulse.value*=Math.exp(-dt*4);
    if(uniforms.pulse.value<.005) uniforms.pulse.value=0;
    return uniforms.pulse.value>0;
  }};
}
