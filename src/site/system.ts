import * as T from "three";
import { centre } from "./centre";
import { type Beat, ease, label, print, slab } from "./paper";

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
  const shade=print(768,512);
  shade.ctx.shadowColor="#14273983";
  shade.ctx.shadowBlur=32;
  shade.ctx.shadowOffsetY=22;
  shade.ctx.fillStyle="#233549";
  shade.ctx.fillRect(86,75,596,348);
  const contact=label(11,7,shade.map);
  contact.material.depthWrite=false;
  contact.rotation.x=-Math.PI/2;
  contact.position.set(-.06,-3.07,2.9);
  laptop.add(contact);
  root.add(laptop,phone);
  laptop.add(hinge,base,keyboard);
  hinge.add(lid,bezel);
  phone.add(casing,glass,lens);
  // The lid and the stack of pages share an origin at the centre of the glass.
  hinge.position.set(0,-2.9,-.17);
  base.position.add(hinge.position);
  keyboard.position.add(hinge.position);
  const loader=new T.TextureLoader();
  const layers=centre.screens.map(({key,at},i)=>{
    const geometry=new T.PlaneGeometry(1,1,40,8);
    const sheet=new T.Mesh(geometry,new T.MeshBasicMaterial({side:T.DoubleSide,color:0xffffff}));
    root.add(sheet);
    return {key,at,sheet,i,small:undefined as boolean|undefined,amount:-1};
  });
  function display(layer:typeof layers[number],small:boolean){
    layer.small=small;
    const material=layer.sheet.material;
    const set=(map:T.Texture)=>{
      if(signal.aborted || layer.small!==small){map.dispose();return}
      map.colorSpace=T.SRGBColorSpace;
      material.map?.dispose();
      material.map=map;
      material.needsUpdate=true;
      wake();
    };
    loader.load(centre.screen(layer.key,small),set,undefined,()=>{
      const fallback=["home","live","fees","home"][layer.i];
      loader.load("/site/"+fallback+(small?"-small":"-wide")+".webp",set);
    });
  }
  // The idle scene preparation also gives the screens time to decode before a rail jump.
  const portrait=matchMedia("(max-width:800px), (max-aspect-ratio:4/5)").matches;
  for(const layer of layers)display(layer,portrait && layer.i>0);

  function peel(layer:typeof layers[number],amount:number) {
    if(layer.amount===amount)return;
    layer.amount=amount;
    const {position,uv}=layer.sheet.geometry.attributes;
    for(let k=0;k<position.count;k++){
      const x=uv.getX(k), y=uv.getY(k);
      const curl=ease((amount*1.8+x+.15*y-1.15)/.8);
      position.setXYZ(k,x-.5-amount*1.45-.22*curl,y-.5+.3*amount+.07*curl,.24*curl);
    }
    position.needsUpdate=true;
    layer.sheet.material.color.setScalar(1-amount*.28);
    layer.sheet.frustumCulled=false;
  }
  const rows=section.querySelectorAll(".steps button");
  let active=-1,cursor=0;
  section.addEventListener("pointermove",e=>{cursor=e.clientX/innerWidth-.5;wake()},{signal});
  return {root,update(p,travel,mobile){
    const enter=ease(p/.168), exit=ease((p-.8)/.2);
    const close=enter*(1-exit);
    const reflow=mobile?ease((p-.088)/.08):0;
    const narrow=reflow>.5;
    const aspect=innerWidth/innerHeight;
    const fullWidth=mobile?Math.min(9.85,3.82/aspect):Math.min(9.7*aspect,13.1);
    const openScale=mobile?.79:.88;
    const zoom=T.MathUtils.lerp(openScale,fullWidth/8.45,enter);
    laptop.rotation.set((1-enter)*.24,(-.26+cursor*.2)*(1-enter),.025*(1-enter));
    laptop.scale.setScalar(zoom);
    laptop.position.y=(1-enter)*.74;
    laptop.visible=enter<1 && reflow<.56;
    const phoneScale=mobile?Math.min(2.75,1.09/aspect):1.19;
    phone.rotation.set(.035*exit,exit*(-.33+cursor*.26),-.09*exit);
    phone.scale.setScalar(phoneScale);
    phone.position.set(0,0,-.28*phoneScale);
    phone.visible=exit>.001;
    const current=Math.max(0,layers.findLastIndex(({at})=>p>=at-.1));
    if(current!==active){
      active=current;
      rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(i===active)));
      section.dataset.screen=String(active);
    }
    section.style.setProperty("--zoom",String(close));
    for(const layer of layers){
      const {sheet,i,at}=layer;
      const amount=i===layers.length-1?0:ease((p-at-.036)/.133);
      const small=narrow || (mobile && i>0) || (i===3 && exit>.46);
      if(layer.small!==small && i<=current+1 && amount<1)display(layer,small);
      sheet.visible=!!sheet.material.map && amount<1 && (i===0 || p>layers[i-1].at+.036);
      if(!sheet.visible)continue;
      peel(layer,amount);
      const width=T.MathUtils.lerp(8.45*zoom,2.53*phoneScale,exit);
      const height=T.MathUtils.lerp(T.MathUtils.lerp(5.28*zoom,fullWidth*844/390,reflow),5.47*phoneScale,exit);
      const map=sheet.material.map;
      if(map){
        // Crop the glass as it changes shape instead of stretching the app text.
        const ratio=width/height/(layer.small?390/844:1.6);
        map.repeat.set(Math.min(1,ratio),Math.min(1,1/ratio));
        map.offset.set((1-map.repeat.x)/2,(1-map.repeat.y)/2);
      }
      sheet.scale.set(width,height,width);
      sheet.rotation.copy(exit>0?phone.rotation:laptop.rotation);
      sheet.position.copy(laptop.position);
      sheet.position.z=(3-i)*.018+.025;
      sheet.rotation.z+=amount*.22;

    }
  }};
}
