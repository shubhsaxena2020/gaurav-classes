import * as T from "three";
import { type Beat, ink, label, paper, print, red, ease, slab } from "./paper";
import { pencil } from "./pencil";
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
  const pen=pencil();
  pen.scale.setScalar(.75);
  pen.rotation.set(.08,-.68,.95,"ZYX");
  const mark=print(256,256);
  const feedback=label(1.8,1.8,mark.map);
  feedback.position.set(0,2.05,.57);
  const burst=new T.Mesh(new T.TorusGeometry(1,.035,8,80),new T.MeshBasicMaterial({color:"#168660",transparent:true,depthWrite:false}));
  burst.position.z=.54;
  watch.add(pen,feedback,burst);
  root.add(watch);
  let count=0,age=2,right=false,aim=0;
  section.addEventListener("pointermove",e=>{aim=e.clientX/innerWidth-.5;wake()},{signal});
  watch.add(rim,body,neck,crown,dial);
  function tick(){
    const seconds=Number(section.dataset.seconds);
    const choices=section.dataset.answers ?? "";
    if(choices.length!==count){
      count=choices.length;
      age=count?0:2;
      const q=questions[count-1];
      right=!!q && q[1][Number(choices[count-1])]===q[2];
      const c=mark.ctx;
      c.clearRect(0,0,256,256);
      c.lineCap="round";
      c.lineWidth=22;
      c.strokeStyle=right?"#136449":red;
      c.beginPath();
      if(right){c.moveTo(48,130);c.lineTo(103,191);c.quadraticCurveTo(141,110,223,47)}
      else {c.moveTo(65,55);c.lineTo(188,202);c.moveTo(189,49);c.lineTo(60,205)}
      c.stroke();
      mark.map.needsUpdate=true;
    }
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
      if(i<choices.length && (i<count-1 || age>=.12)){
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
  return {root,update(_,travel,phone,dt){
    const before=age;
    age+=dt;
    if(before<.12 && age>=.12)tick();
    const hit=ease(age/.12)-ease((age-.16)/.38);
    pen.visible=age<.54;
    pen.position.set((count-5.5)*.37+4*(1-hit),-1.63+4*(1-hit),.47+6*(1-hit));
    feedback.visible=age>=.12 && age<1.05;
    feedback.scale.setScalar(.65+.35*ease((age-.12)/.11));
    burst.visible=right && age>=.12 && age<.81;
    burst.scale.setScalar(.1+4.1*ease((age-.12)/.69));
    burst.material.opacity=1-ease((age-.53)/.28);
    watch.rotation.set(.08+travel,(phone?-.16:-.3)+travel*.6+aim*.33,-.21+travel*.67);
    watch.scale.setScalar(1-.48*Math.abs(travel));
    return age<1.1;
  }};
}
