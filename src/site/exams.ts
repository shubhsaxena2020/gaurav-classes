import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, ink, paper, print, red } from "./paper";

function ticket(i:number,back:boolean) {
  const [name,title,fit,papers]=centre.exams[i];
  const {ctx,map}=print(720,1040);
  const color=i%2?red:ink;
  ctx.fillStyle=paper;
  ctx.fillRect(0,0,720,1040);
  ctx.fillStyle=color;
  ctx.fillRect(0,0,720,153);
  ctx.fillStyle=paper;
  ctx.font="bold 50px Arial";
  ctx.fillText(centre.name.toUpperCase(),36,69);
  ctx.font="bold 24px monospace";
  ctx.fillText("ADMIT CARD  /  "+centre.city.toUpperCase(),39,114);
  ctx.font="bold 68px Arial";
  ctx.fillText("★",603,103);
  ctx.fillStyle=ink;
  ctx.strokeStyle=red;
  ctx.lineWidth=3;
  if(!back){
    ctx.font="bold 24px monospace";
    ctx.fillText("EXAMINATION                         0"+(i+1)+" / 08",39,232);
    ctx.textAlign="center";
    ctx.font="900 201px Arial";
    for(const [offset,tint] of [[6,"#bfae90"],[3,"#ffffff"],[0,ink]] as const){
      ctx.fillStyle=tint;
      ctx.fillText(name.toUpperCase(),358,463+offset,656);
    }
    ctx.textAlign="left";
    ctx.fillStyle=red;
    ctx.font="bold 23px monospace";
    ctx.fillText("ROLL NUMBER",40,558);
    for(let j=0;j<10;j++){
      const x=40+j*64;
      ctx.strokeRect(x,579,64,74);
      ctx.beginPath();
      ctx.arc(x+32,704,21,0,Math.PI*2);
      ctx.stroke();
      ctx.fillText(String(j),x+25,712);
    }
  }else{
    let y=263;
    function lines(str:string,size:number,color:string){
      ctx.fillStyle=color;
      ctx.font="bold "+size+"px Arial";
      let line="";
      for(const word of str.split(" ")){
        if(ctx.measureText(line+word).width>630){
          ctx.fillText(line,43,y);
          line="";
          y+=size*1.17;
        }
        line+=word+" ";
      }
      ctx.fillText(line,43,y);
      y+=size*1.17+24;
    }
    lines(title,45,ink);
    lines(fit,36,ink);
    lines("SAMPLE PAPER",24,red);
    lines(papers,32,ink);
  }
  ctx.fillStyle=ink;
  for(let j=0;j<100;j++) ctx.fillRect(42+j*5,855,1+(j*j%4)+(j%3),90);
  ctx.font="bold 24px monospace";
  ctx.fillText("SAMPLE   /   CANDIDATE COPY",42,994);
  ctx.font="900 72px Arial";
  ctx.fillText("0"+(i+1),585,926);
  return map;
}

function stock(i:number){
  const geometry=new T.BoxGeometry(4.78,6.91,.15,24,8,1);
  const uniforms={
    front:{value:ticket(i,false)}, reverse:{value:ticket(i,true)},
    bend:{value:0}, blur:{value:0}, glint:{value:0},
  };
  const material=new T.ShaderMaterial({uniforms,
    vertexShader:`varying vec2 v; varying float side; uniform float bend;
      void main(){
        v=uv; side=normal.z;
        vec3 q=position;
        q.z+=q.x*q.x*bend;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(q,1.);
      }`,
    fragmentShader:`varying vec2 v; varying float side;
      uniform sampler2D front,reverse; uniform float blur,glint;
      void main(){
        if(abs(side)<.5){gl_FragColor=vec4(.76,.66,.53,1.);return;}
        vec2 d=vec2(min(v.x,1.-v.x)*.692,v.y-.225);
        if(length(d)<.022 || (abs(d.y)<.002 && fract(v.x*36.)<.57)) discard;
        vec3 c=side>0.?texture2D(front,v,blur).rgb:texture2D(reverse,v,blur).rgb;
        if(abs(v.y-.842)<.012){
          float t=v.x+.25*v.y+glint;
          float foil=pow(.5+.5*cos(12.*t),5.);
          c=mix(vec3(.57,.27,.045),vec3(1.,.93,.55),foil+.13*sin(t*330.));
        }
        c*=(1.-.32*blur/4.)*(.90+.10*v.x);
        c+=.012*(fract(543.16*fract(dot(gl_FragCoord.xy,vec2(.072,.0041))))-.5);
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }`,
  });
  material.addEventListener("dispose",()=>{
    uniforms.front.value.dispose();
    uniforms.reverse.value.dispose();
  });
  return new T.Mesh(geometry,material);
}

export function exams(section:HTMLElement,wake:()=>void,signal:AbortSignal):Beat {
  const root=new T.Group();
  const cards=centre.exams.map((_,i)=>stock(i));
  root.add(...cards);
  const art=section.querySelector<HTMLElement>(".deck")!;
  const observer=new MutationObserver(wake);
  observer.observe(section,{attributes:true,subtree:true,attributeFilter:["data-index","data-drag","data-back"]});
  signal.addEventListener("abort",()=>observer.disconnect());
  const wrap=(n:number)=>T.MathUtils.euclideanModulo(n+4,8)-4;
  let index=0, cursor=0, tilt=0;
  art.addEventListener("pointermove",e=>{cursor=e.clientX/innerWidth-.5;wake()},{signal});
  art.addEventListener("pointerleave",()=>{cursor=0;wake()},{signal});
  return {root,update(p,travel,phone,dt){
    const target=Number(section.dataset.index);
    const delta=wrap(Number(art.dataset.drag??target)-index);
    index+=delta*(1-Math.exp(-dt*(art.dataset.drag?22:9)));
    tilt+=(cursor-tilt)*(1-Math.exp(-dt*7));
    const lift=ease(1+travel*1.5);
    root.rotation.x=.06-p*.12+(1-lift)*.82;
    const scale=phone?Math.min(1.55,innerHeight/innerWidth*.88):1;
    let turning=false;
    cards.forEach((card,i)=>{
      const x=wrap(i-index), d=Math.abs(x), angle=x*Math.PI/4;
      const back=i===target && section.dataset.back==="true";
      const turn=(back?Math.PI:0)-(card.userData.turn??0);
      card.userData.turn=(card.userData.turn??0)+turn*(1-Math.exp(-dt*11));
      turning ||= Math.abs(turn)>.001;
      card.position.set(Math.sin(angle)*8.3*scale,-.05+.06*Math.cos(angle),(16+4*p)*(Math.cos(angle)-1)*scale);
      card.rotation.set(.04,-angle*.79+tilt*.32+.095+card.userData.turn,.068*x+.085*(p-.5));
      card.scale.setScalar(scale*(.35+.65*lift));
      const {bend,glint,blur}=card.material.uniforms;
      bend.value=Math.max(-.16,Math.min(.16,delta*.28))+.009;
      glint.value=.8*tilt+.22*x+p*.22;
      blur.value=3.25*ease(d/1.45);
    });
    return Math.abs(delta)>.001 || turning || Math.abs(cursor-tilt)>.001;
  }};
}
