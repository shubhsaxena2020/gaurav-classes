import * as T from "three";
import { centre } from "./centre";
import { type Beat, ink, label, print, red, shadow, slab } from "./paper";

export function day(section: HTMLElement): Beat {
  const root=new T.Group(), dial=new T.Group();
  const {ctx,map}=print(1024,1024);
  ctx.translate(512,512);
  ctx.lineWidth=7;
  ctx.strokeStyle=red;
  ctx.beginPath();
  ctx.arc(0,0,482,0,Math.PI*2);
  ctx.stroke();
  ctx.textAlign="center";
  ctx.textBaseline="middle";
  const angle = Math.PI/6;
  for(let i=0;i<60;i++){
    const a=i*angle/5;
    ctx.save();
    ctx.rotate(a);
    ctx.fillStyle=ink;
    ctx.fillRect(-4,-464,8,i%5?16:39);
    ctx.restore();
    if(i%5) continue;
    const x=355*Math.sin(a),y=-355*Math.cos(a);
    const batch=centre.sampleDay.find(item=>item.hour%12===i/5);
    if(batch){
      ctx.beginPath();
      ctx.arc(x,y,54,0,2*Math.PI);
      ctx.fillStyle=batch.live?"#136449":red;
      ctx.fill();
    }
    ctx.fillStyle=batch?"#ffffff":ink;
    ctx.font="bold 63px Arial";
    ctx.fillText(String(i/5||12),x,y+3);
  }
  const disc = new T.Mesh(new T.CylinderGeometry(4.2,4.15,.5,96),new T.MeshStandardMaterial({color:0xfff9ed}));
  disc.rotation.x=Math.PI/2;
  const ring = new T.Mesh(new T.TorusGeometry(4.14,.17,12,112),new T.MeshStandardMaterial({color:ink,roughness:.32}));
  ring.position.z=.24;
  const face=label(8.4,8.4,map);
  face.position.z=.27;
  const hand=new T.Group();
  const needle=slab(.18,2.46,.11,.052,red);
  needle.position.y=.95;
  hand.add(needle);
  hand.position.z=.44;
  const hub=new T.Mesh(new T.SphereGeometry(.23,24,16),ring.material);
  hub.position.z=.52;
  const floor=shadow(11.5,1.45);
  floor.position.set(0,-4.44,-1);
  dial.add(disc,ring,face,hand,hub);
  root.add(dial,floor);
  const rows=section.querySelectorAll(".steps button");
  let active=-1;
  return {root,update(p,travel){
    const slots=centre.sampleDay;
    const pos=p*(slots.length-1);
    const index=Math.floor(pos);
    const hour=T.MathUtils.lerp(slots[index].hour,slots[Math.min(index+1,slots.length-1)].hour,pos-index);
    hand.rotation.z=-hour*angle;
    dial.rotation.set(.14+travel*.83,-.31+.56*p,travel*.76);
    if(active!==Math.round(pos)){
      active=Math.round(pos);
      rows.forEach((el,i)=>el.setAttribute("aria-pressed",String(i===active)));
    }
  }};
}
