import * as T from "three";
import { type Beat, ink, label, paper, print, red, shadow, slab } from "./paper";
import { questions } from "./questions";

export function round(section: HTMLElement,wake:()=>void,signal:AbortSignal): Beat {
  const root = new T.Group(), watch = new T.Group();
  const metal = new T.MeshStandardMaterial({color:"#c0bfcc",metalness:.5,roughness:.22});
  const body = new T.Mesh(new T.CylinderGeometry(3.72,3.68,.84,96),metal);
  body.rotation.x=Math.PI/2;
  const rim=new T.Mesh(new T.TorusGeometry(3.59,.19,16,96),metal);
  rim.position.z=.42;
  const crown=slab(1.26,.56,.78,.15,red);
  crown.position.y=4.18;
  const neck=slab(.78,.7,.56,.08,"#8c8791",.36);
  neck.position.y=3.8;
  const {ctx,map}=print(768,768);
  const dial=label(7.1,7.1,map);
  dial.position.z=.45;
  const foot=shadow(11,1.5);
  foot.position.set(0,-4.5,-1);
  root.add(watch,foot);
  watch.add(rim,body,neck,crown,dial);
  function tick(){
    const seconds=Number(section.dataset.seconds);
    const choices=section.dataset.answers ?? "";
    ctx.fillStyle=paper;
    ctx.beginPath();
    ctx.arc(384,384,380,0,2*Math.PI);
    ctx.fill();
    for(let i=0;i<60;i++){
      ctx.save();
      ctx.translate(384,384);
      ctx.rotate(i*Math.PI/30);
      ctx.fillStyle=i<seconds?red:"#d6cfc3";
      ctx.fillRect(-6,-356,12,i%5?30:55);
      ctx.restore();
    }
    ctx.textAlign="center";
    ctx.fillStyle=ink;
    ctx.font="900 242px Arial";
    ctx.fillText(String(seconds).padStart(2,"0"),384,438);
    ctx.font="bold 32px monospace";
    ctx.fillText("SECONDS",384,502);
    for(let i=0;i<10;i++){
      ctx.beginPath();
      ctx.arc(204+i*40,560,14,0,Math.PI*2);
      ctx.strokeStyle=ink;
      ctx.lineWidth=3;
      ctx.stroke();
      if(i<choices.length){
        ctx.fillStyle=questions[i][1][Number(choices[i])]===questions[i][2]?"#136449":red;
        ctx.fill();
      }
    }
    map.needsUpdate=true;
    wake();
  }
  tick();
  const observer = new MutationObserver(tick);
  observer.observe(section,{attributes:true,attributeFilter:["data-seconds","data-answers"]});
  signal.addEventListener("abort",()=>observer.disconnect());
  return {root,update(_,travel){
    watch.rotation.set(.08+travel,-.3+travel*.6,-.21+travel*.67);
    watch.scale.setScalar(1-.48*Math.abs(travel));
  }};
}
