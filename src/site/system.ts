import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, label, print, shadow, slab } from "./paper";

export function system(section:HTMLElement,wake:()=>void,signal:AbortSignal): Beat {
  const root=new T.Group(), laptop=new T.Group(), hinge=new T.Group(), phone=new T.Group();
  const silver="#aeafba", charcoal="#181a21";
  const base=slab(8.86,.23,5.6,.11,silver,.38);
  base.position.z=2.7;
  const keys=print(800,450);
  keys.ctx.fillStyle=charcoal;
  for(let row=0;row<6;row++)for(let col=0;col<15;col++){
    keys.ctx.beginPath();
    keys.ctx.roundRect(8+col*53,18+row*45,48,39,6);
    keys.ctx.fill();
  }
  keys.ctx.strokeStyle="#5b5e64";
  keys.ctx.lineWidth=3;
  keys.ctx.strokeRect(252,310,296,130);
  const keyboard=label(7.9,4.95,keys.map);
  keyboard.rotation.x=-Math.PI/2;
  keyboard.position.set(0,.127,2.65);
  const lid=slab(8.86,5.73,.22,.1,silver,.45);
  const bezel=slab(8.8,5.69,.16,.08,charcoal);
  lid.position.y=2.86;
  bezel.position.set(0,2.86,.066);
  const casing=slab(2.84,5.94,.43,.21,"#454a57",.47);
  const glass=slab(2.75,5.87,.3,.14,charcoal);
  glass.position.z=.1;
  const lens=slab(.67,.092,.054,.026,"#6b7078",.4);
  lens.position.set(0,2.816,.26);
  const floor=shadow(13,2.5);
  floor.position.set(0,-3.75,1);
  root.add(laptop,phone,floor);
  laptop.add(hinge,base,keyboard);
  hinge.add(lid,bezel);
  phone.add(casing,glass,lens);

  const loader=new T.TextureLoader();
  const screens=centre.screens.map(([key])=>{
    const wide=label(8.45,5.28,new T.Texture());
    const small=label(2.53,5.47,new T.Texture());
    wide.position.set(0,2.9,.16);
    small.position.z=.265;
    hinge.add(wide);
    phone.add(small);
    return {key,wide,small};
  });
  const rows=section.querySelectorAll(".steps button");
  let loaded=false, active=-1;
  return {root,update(p,travel,mobile){
    if (!loaded) {
      loaded=true;
      for(const {key,wide,small} of screens){
        for(const screen of [wide,small]){
          const map=loader.load(`/site/${key}-${screen===wide?"wide":"small"}.webp`,()=>{
            if(!signal.aborted) wake();
          });
          map.colorSpace=T.SRGBColorSpace;
          screen.material.map=map;
        }
      }
    }
    const pos=p*(screens.length-1);
    const change=Math.sin(pos*Math.PI)**6;
    if (Math.round(pos)!==active) {
      active=Math.round(pos);
      rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(i===active)));
      screens.forEach(({wide,small},i)=>wide.visible=small.visible=i===active);
    }
    laptop.position.set(-.78,-2,0);
    laptop.rotation.set(.25+change*.16,.28-.38*p,-.045);
    hinge.rotation.x=1.45*(1-ease(1+travel))-.16;
    phone.position.set(2.78-change,-.45,3.7+change);
    phone.rotation.set(-.06,-.28+change*.65,-.1+travel*.5);
    const k=mobile ? .8 : .86;
    laptop.scale.setScalar(k);
    phone.scale.setScalar(k);
  }};
}
