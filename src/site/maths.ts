import * as T from "three";
import outlines from "./anton.json";
import { type Beat, ease, label, print, unit } from "./paper";

// Cap height in the Anton subset. Keep the original quadratic curves and counters.
const cap = 1761;
function glyph(char: string) {
  const [width, commands] = outlines[char as keyof typeof outlines] as [number, [string,...number[]][]];
  const path = new T.ShapePath();
  for (const [op,x,y,u,v] of commands) {
    if (op==="m") path.moveTo(x/cap,y/cap);
    if (op==="l") path.lineTo(x/cap,y/cap);
    if (op==="q") path.quadraticCurveTo(x/cap,y/cap,u/cap,v/cap);
    if (op==="c") path.currentPath!.closePath();
  }
  const geometry = new T.ExtrudeGeometry(path.toShapes(false), {
    depth:.16, curveSegments:5, bevelSize:.009, bevelThickness:.015, bevelSegments:2,
  });
  geometry.translate(-width/(2*cap),-.5,-.08);
  return {geometry, width:width/cap};
}

export function maths(section: HTMLElement, wake: () => void, signal: AbortSignal): Beat {
  const root=new T.Group(), board=new T.Group();
  const letters=new Map<string,ReturnType<typeof glyph>>();
  const chalk=new T.MeshStandardMaterial({color:"#fffcf0",roughness:.55});
  const gold=new T.MeshStandardMaterial({color:"#ffc144",roughness:.31});
  const edge=new T.MeshStandardMaterial({color:"#79a6da",roughness:.41});
  function text(value:string) {
    const group=new T.Group();
    let x=0;
    for(const char of value) {
      const key=char==="²"?"2":char;
      if(!letters.has(key)) letters.set(key,glyph(key));
      const {width,geometry}=letters.get(key)!;
      const scale=char==="²"?.52:1;
      const mesh=new T.Mesh(geometry,["+−ab".includes(key)?gold:chalk,edge]);
      mesh.scale.setScalar(scale);
      mesh.position.set(x+width*scale/2,char==="²"?.39:0,0);
      group.add(mesh);
      x+=width*scale+.055;
    }
    group.children.forEach(d=>d.position.x-=x/2);
    board.add(group);
    return group;
  }
  const formula=text("(856+167)²+(856−167)²"), numbers=text("856²+167²");
  const pair=text("(a+b)²+(a−b)²"), lower=text("a²+b²"), factor=text("(a²+b²)"), answer=text("2");
  const bar=new T.Mesh(new T.BoxGeometry(1,.024,.055),chalk);
  board.add(bar);
  const {map,ctx}=print(1600,720);
  ctx.font="italic 57px 'Segoe Print', cursive";
  ctx.fillStyle="#d7eaff";
  ["1023² + 689²", "856² = 732736", "1046529 + 474721", "167² = 27889", "1521250 ÷ 760625"].forEach((line,i)=>{
    ctx.save();
    ctx.translate(i%2?1030:50,95+i*136);
    ctx.rotate(i%2?.08:-.09);
    ctx.fillText(line,0,0);
    ctx.restore();
  });
  const work=label(14,6.3,map);
  work.position.z=-1.6;
  work.material.depthWrite=false;
  const dustPositions = new Float32Array(1200*3);
  for(let i=0;i<dustPositions.length;i+=3){
    dustPositions[i]=(Math.random()-.5)*7;
    dustPositions[i+1]=(Math.random()-.5)*4;
    dustPositions[i+2]=Math.random()*2;
  }
  const dustGeometry = new T.BufferGeometry();
  dustGeometry.setAttribute("position",new T.BufferAttribute(dustPositions,3));
  const dust=new T.Points(dustGeometry,new T.PointsMaterial({size:.025,color:"#fff9d8",transparent:true,depthWrite:false}));
  board.add(dust);
  root.add(board,work);
  const rows=section.querySelectorAll("button");
  const clock=section.querySelector<HTMLElement>(".example-time b")!;
  const note=section.querySelector<HTMLElement>(".equation")!;
  const sum=note.textContent!;
  let active=-1, pointer=0;
  section.addEventListener("pointermove",e=>{pointer=e.clientX/innerWidth-.5;wake()},{signal});
  return {root,update(p,travel,phone){
    const step=Math.round(p*4);
    if(active!==step){
      active=step;
      rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(i===step)));
      note.style.color=step===2?"#ffcb61":"";
      note.textContent=[sum,"1,521,250 ÷ 760,625 = 2","a = 856     b = 167","(a + b)² + (a − b)² = 2(a² + b²)",sum][step];
    }
    const seconds=Math.round(58*ease(p*4)-52*ease((p-.32)/.58));
    if(clock.textContent!==seconds+"s") clock.textContent=seconds+"s";
    const swap=ease((p-.31)/.15), open=ease((p-.56)/.14), crush=ease((p-.75)/.13);
    const out=1-ease((p-.31)/.075), into=ease((p-.385)/.075);
    const drift=Math.sin(Math.PI*unit(p/.42));
    const scale=(phone?1:innerWidth/innerHeight)*.78;
    board.scale.setScalar(Math.min(scale,1.68)*(1+drift*.035));
    board.scale.y*=phone?1.55:1;
    board.rotation.set(-.09+.1*p,.24-.48*drift+pointer*.19,-.048+.07*p);
    board.position.set(-drift*.14,0,travel*2);
    const pass=Math.sin(Math.PI*unit((p-.035)/.17))**4;
    formula.children.forEach((digit,i)=>{
      digit.position.z=pass*(1.25+Math.sin(i*.46)*.9);
      digit.rotation.y=pass*Math.cos(i*.45)*.65;
    });
    const w=11-3.5*swap-3.6*open;
    bar.scale.x=w*(1-crush);
    function place(obj:T.Group,k:number,y:number){
      obj.visible=k>0;
      obj.scale.set(1,k,1);
      obj.position.y=y;
    }
    place(formula,out,.81);
    place(numbers,out,-.81);
    place(pair,into*(1-ease((p-.56)/.07)),.81);
    place(lower,into*(1-crush),-.81*(1-crush));
    place(factor,ease((p-.63)/.07)*(1-crush),.81*(1-crush));
    factor.position.x=.37;
    answer.visible=p>.63;
    answer.position.set(-1.58*(1-crush),.81*(1-crush),crush);
    answer.scale.setScalar(ease((p-.63)/.07)*(1+crush*(phone?3.8:2.5)));
    answer.rotation.y=.25*crush;
    const scribble=unit((p-.04)*5);
    map.offset.y=1-scribble;
    map.repeat.y=scribble;
    work.scale.y=scribble;
    work.position.y=(1-scribble)*3.15;
    work.scale.x=phone?.72:1.2;
    work.material.opacity=.5*(1-swap);
    work.visible=scribble>0 && swap<1;
    const spray=unit((p-.775)/.195);
    dust.visible=spray>0 && spray<1;
    dust.scale.set(.55+spray,spray*1.6,spray*2);
    dust.position.y=-spray*spray;
    dust.material.opacity=Math.sin(spray*Math.PI);
  }};
}
