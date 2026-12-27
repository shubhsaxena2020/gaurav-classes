import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, ink, label, paper, print, red, slab } from "./paper";

function stamp(){
  const handle=new T.Group();
  const profile=[[0,0],[1,0],[1,.1],[.96,.13],[.96,.39],[.93,.44],[.48,.47],
    [.31,.55],[.24,.81],[.28,1.04],[.45,1.41],[.48,1.72],[.39,1.99],[.15,2.1],[0,2.1]];
  const lathe=new T.LatheGeometry(profile.map(([r,y])=>new T.Vector2(r,y)),64);
  const grip=new T.Mesh(lathe,new T.MeshStandardMaterial({color:"#b41021",roughness:.24}));
  const band=new T.Mesh(new T.CylinderGeometry(.98,.99,.12,64),new T.MeshStandardMaterial({color:"#edbb66",metalness:.48}));
  band.position.y=.17;
  handle.add(grip,band);
  handle.rotation.x=Math.PI/2;
  return handle;
}

export function admission(section:HTMLElement,wake:()=>void,signal:AbortSignal):Beat {
  const root=new T.Group(), card=new T.Group(), handle=stamp();
  const {ctx,map}=print(1440,740);
  const stock=slab(9,4.625,.09,.04,"#d7b795");
  const face=label(9,4.625,map);
  face.position.z=.05;
  const shade=print(768,512);
  shade.ctx.shadowBlur=30;
  shade.ctx.shadowColor="#35182466";
  shade.ctx.shadowOffsetY=16;
  shade.ctx.fillStyle="#432d2422";
  shade.ctx.fillRect(82,98,604,310);
  const shadow=label(11.46,7.64,shade.map);
  shadow.position.set(.1,-.1,-.15);
  card.add(stock,face,handle,shadow);
  root.add(card);
  const input=section.querySelector("input")!;
  function draw(sealed:boolean){
    ctx.fillStyle=paper;
    ctx.fillRect(0,0,1440,740);
    ctx.fillStyle=ink;
    ctx.fillRect(0,0,1440,155);
    ctx.fillStyle=paper;
    ctx.font="bold 75px Arial";
    ctx.fillText("★  "+centre.name.toUpperCase(),55,104);
    ctx.font="bold 37px monospace";
    ctx.fillText(centre.city.toUpperCase(),1188,94);
    ctx.fillStyle=red;
    ctx.font="bold 35px monospace";
    ctx.fillText("SAMPLE ADMIT CARD   /   FREE DEMO CLASS",60,235);
    ctx.fillStyle=ink;
    ctx.font="bold 32px monospace";
    ctx.fillText("STUDENT NAME",60,333);
    ctx.fillStyle=input.value.trim()?ink:"#97999c";
    const name=input.value.trim() || "Your name";
    ctx.font="bold 84px Arial";
    if(name.length>28){
      ctx.font="bold 47px Arial";
      ctx.fillText(name.slice(0,40),60,407,938);
      ctx.fillText(name.slice(40),60,462,938);
    }else ctx.fillText(name,56,449,935);
    ctx.strokeStyle=red;
    ctx.lineWidth=3;
    ctx.beginPath();
    ctx.moveTo(60,486);ctx.lineTo(987,486);ctx.stroke();
    ctx.save();
    ctx.setLineDash([18,12]);
    ctx.beginPath();ctx.moveTo(0,563);ctx.lineTo(1440,563);ctx.stroke();
    ctx.restore();
    ctx.fillStyle=ink;
    for(let i=0;i<92;i++)ctx.fillRect(59+i*6,608,1+i*i%5,85);
    ctx.font="bold 33px monospace";
    ctx.fillText("DO NOT WRITE BELOW THIS LINE",769,668);
    if(sealed){
      ctx.save();
      ctx.translate(1205,368);
      ctx.rotate(-.31);
      ctx.strokeStyle=ctx.fillStyle="#b01426";
      for(const r of [161,146,98]){
        ctx.lineWidth=r===146?3:10;
        ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke();
      }
      ctx.fillStyle=paper;ctx.fillRect(-170,-50,340,100);
      ctx.fillStyle="#b01426";ctx.textAlign="center";
      ctx.font="900 76px Arial";ctx.fillText("DEMO",0,27);
      ctx.font="bold 42px Arial";
      ctx.fillText("★",0,-58);ctx.fillText("★",0,89);
      ctx.restore();
    }
    map.needsUpdate=true;
  }
  let elapsed=1, printed="", sealed=false, tilt=0;
  draw(false);
  input.addEventListener("input",()=>{
    if(!printed && input.value.trim())elapsed=0;
    printed=input.value.trim();
    draw(sealed);
    wake();
  },{signal});
  section.addEventListener("pointermove",e=>{tilt=e.clientX/innerWidth-.5;wake()},{signal});
  return {root,update(p,travel,phone,dt){
    elapsed=Math.min(1,elapsed+dt*1.65);
    const drop=elapsed<1?elapsed:printed?1:p;

    const press=ease((drop-.06)/.34)-ease((drop-.5)/.43);
    const impact=Math.sin(Math.PI*ease((drop-.36)/.22));
    const inked=drop>=.395;
    if(inked!==sealed){sealed=inked;draw(sealed)}
    handle.rotation.x=Math.PI/2-.34*(1-press);
    handle.position.set(3.02+(1-press)*3.4,(1-press)*3.7,.06+(1-press)*9);
    handle.visible=press>.015;
    card.rotation.set(-.12+.1*press,-.08+tilt*.14,-.055+.55*travel);
    card.position.set(0,-impact*.11,-impact*.4);
    card.scale.setScalar((phone?2.14:1.94)*(.78+.22*ease(1+travel)));
    return elapsed<1;
  }};
}
