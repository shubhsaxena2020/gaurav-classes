import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, ink, label, paper, print, red, shadow, slab } from "./paper";

function ticket(name: string, i: number) {
  const { ctx, map } = print(640, 864);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 640, 864);
  ctx.strokeStyle = "#b0a89d";
  ctx.lineWidth = 5;
  ctx.strokeRect(0, 0, 640, 864);
  ctx.fillStyle = i % 2 ? ink : red;
  ctx.fillRect(0, 0, 640, 138);
  ctx.fillStyle = paper;
  ctx.font = "bold 45px Arial";
  ctx.fillText(centre.name.toUpperCase(), 36, 64);
  ctx.font = "bold 23px monospace";
  ctx.fillText("ADMIT CARD   /   " + centre.city.toUpperCase(), 38, 105);
  ctx.fillText("0" + (i+1), 553, 105);
  ctx.fillStyle = ink;
  ctx.font = "bold 24px monospace";
  ctx.fillText("★   EXAMINATION", 36, 205);
  ctx.font = "900 158px Arial";
  ctx.fillText(name.toUpperCase(), 26, 363, 580);
  ctx.fillStyle = ctx.strokeStyle = red;
  ctx.lineWidth = 3;
  ctx.font = "bold 21px monospace";
  ctx.fillText("ROLL NUMBER", 38, 440);
  for (let j=0; j<10; j++) {
    const x = 37 + j * 57;
    ctx.strokeRect(x, 465, 57, 67);
    ctx.beginPath();
    ctx.arc(x+29, 578, 19, 0, 2*Math.PI);
    ctx.stroke();
    ctx.fillText(String(j),x+22,585);
  }
  ctx.setLineDash([12, 10]);
  ctx.strokeRect(-5, 658, 670, 230);
  ctx.fillStyle = ink;
  for(let j=0;j<94;j++) ctx.fillRect(40+j*6,705, 1+(j*j%5),75);
  ctx.fillText("SAMPLE       /       CANDIDATE COPY", 42, 825);
  const tile = slab(5.3, 7.12, .09, .045, "#d7c7b9");
  const face = label(5.28, 7.1, map);
  face.position.z=.065;
  face.material.transparent=false;
  tile.add(face);
  return tile;
}

export function exams(section: HTMLElement, wake: () => void, signal: AbortSignal): Beat {
  const root = new T.Group(), fan = new T.Group();
  const cards = centre.exams.map(([title],i)=>ticket(title, i));
  const base = shadow(12, 1.75);
  base.position.set(0,-4,-1.5);
  root.add(fan,base);
  fan.add(...cards);
  const art = section.querySelector<HTMLElement>(".deck")!;
  const observer = new MutationObserver(wake);
  observer.observe(section,{attributes:true,subtree:true,attributeFilter:["data-index","data-drag"]});
  signal.addEventListener("abort",()=>observer.disconnect());
  const dots = new T.InstancedMesh(new T.TorusGeometry(.11,.018,5,18),new T.MeshBasicMaterial({color:red}),80);
  fan.add(dots);
  const item = new T.Object3D();
  let index = 0;
  const wrap = (n: number) => T.MathUtils.euclideanModulo(n+4,8)-4;
  return {root,update(_,travel,phone,dt){
    const delta=wrap(Number(art.dataset.drag ?? section.dataset.index)-index);
    index += delta*(1-Math.exp(-dt*10));
    const lift = ease(1+travel*1.48);
    fan.rotation.set(-.12-(1-lift)*1.2,.13+travel*.4,.085+travel*.36);
    fan.scale.setScalar((phone ? .89 : .94)*(.2+.8*lift));
    cards.forEach((card,i)=>{
      const x = wrap(i-index), d = Math.abs(x);
      card.position.set(Math.sin(x*.72)*2.44,-d*.24,-d*.95);
      card.rotation.set(.04*d,-x*.07,-x*.22);
      card.scale.setScalar((1-.22*ease(d-2.5))*(.04+.96*ease(lift*1.6-.6)));
    });
    dots.visible=lift<1;
    if(dots.visible)for(let j=0;j<80;j++){
      const k=j%10, c=cards[Math.floor(j/10)];
      item.position.set((k-4.5)*.47,-1.2,.12).applyEuler(c.rotation).add(c.position);
      item.position.lerp(new T.Vector3(k-5,9-Math.floor(j/10),2),1-lift);
      item.scale.setScalar(1-ease((lift-.76)*4.2));
      item.updateMatrix();
      dots.setMatrixAt(j,item.matrix);
    }
    dots.instanceMatrix.needsUpdate=true;
    return Math.abs(delta)>.001;
  }};
}
