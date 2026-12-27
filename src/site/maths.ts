import * as T from "three";
import { type Beat, ease, ink, label, paper, print, red, shadow, slab } from "./paper";

// Outlines in a ten by fourteen unit drafting grid, with counter paths after the slash.
const glyphs:Record<string,string> = {
  "0":"3 0 7 0 10 3 10 11 7 14 3 14 0 11 0 3/4 3 3 4 3 10 4 11 6 11 7 10 7 4 6 3",
  "1":"1 0 9 0 9 3 7 3 7 14 4 14 1 11 1 8 4 10 4 3 1 3",
  "2":"0 0 10 0 10 3 4 3 10 9 10 12 8 14 2 14 0 12 0 9 3 9 3 11 7 11 7 10 0 3",
  "3":"0 2 2 0 8 0 10 2 10 6 8 7 10 8 10 12 8 14 2 14 0 12 0 10 3 10 3 11 7 11 7 8.5 4 8.5 4 5.5 7 5.5 7 3 3 3 3 4 0 4",
  "7":"0 11 6.5 11 2 0 5.5 0 10 11 10 14 0 14",
  "8":"2 0 8 0 10 2 10 6 8.5 7 10 8 10 12 8 14 2 14 0 12 0 8 1.5 7 0 6 0 2/3 3 3 5.5 7 5.5 7 3/3 8.5 3 11 7 11 7 8.5",
  "+":"0 5.5 3.5 5.5 3.5 2 6.5 2 6.5 5.5 10 5.5 10 8.5 6.5 8.5 6.5 12 3.5 12 3.5 8.5 0 8.5",
};

function number(value: string, color: string) {
  const group = new T.Group();
  for (const [i, char] of [...value].entries()) {
    const loops = glyphs[char].split("/").map(path=>{
      const a=path.split(" ").map(Number);
      return Array.from({length:a.length/2}, (_,j)=>new T.Vector2((a[2*j]-5)/10,(a[2*j+1]-7)/10));
    });
    const shape = new T.Shape();
    loops.forEach((loop, index) => {
      const path = index ? new T.Path() : shape;
      const radius = char === "+" || char === "1" || char === "7" ? .03 : .22;
      loop.forEach((v, j) => {
        const from = v.clone().lerp(loop[(j+loop.length-1)%loop.length],radius);
        const to = v.clone().lerp(loop[(j+1)%loop.length],radius);
        if (j) path.lineTo(from.x,from.y);
        else path.moveTo(from.x,from.y);
        path.quadraticCurveTo(v.x,v.y,to.x,to.y);
      });
      path.closePath();
      if (index) shape.holes.push(path);
    });
    const geometry = new T.ExtrudeGeometry(shape,{depth:.25,curveSegments:4,bevelSegments:2,bevelSize:.018,bevelThickness:.03});
    const digit = new T.Mesh(geometry,new T.MeshStandardMaterial({color,roughness:.35}));
    digit.position.x=(i-(value.length-1)/2)*1.2;
    group.add(digit);
  }
  return group;
}

export function maths(section: HTMLElement): Beat {
  const root=new T.Group(), dial = new T.Group();
  const {ctx,map}=print(384,384);
  const face=label(3,3,map);
  face.position.z=.22;
  const rim = new T.Mesh(new T.TorusGeometry(1.46,.115,12,80),new T.MeshStandardMaterial({color:ink}));
  rim.position.z=.23;
  const caseBack = new T.Mesh(new T.CylinderGeometry(1.49,1.49,.4,64),rim.material);
  caseBack.rotation.x=Math.PI/2;
  const crown=slab(.64,.35,.4,.09,red);
  crown.position.y=1.7;
  dial.add(face,rim,caseBack,crown);
  dial.position.y=2.65;
  const terms=["18","+","27","+","73","+","82"].map((n,i)=>number(n,i%2 ? red : ink));
  const result=number("200",red);
  const base=shadow(10,1.3);
  base.position.y=-3.6;
  root.add(dial,...terms,result,base);
  const rows=section.querySelectorAll(".steps button");
  let last=-1;
  return {root,update(p,travel){
    const seconds=Math.round(58-52*p);
    if(seconds!==last){
      last=seconds;
      rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(Math.round(p*2)===i)));
      ctx.fillStyle=paper;
      ctx.beginPath();
      ctx.arc(192,192,183,0,Math.PI*2);
      ctx.fill();
      for(let i=0;i<60;i++){
        ctx.save();
        ctx.translate(192,192);
        ctx.rotate(i*Math.PI/30);
        ctx.fillStyle=i<seconds?red:"#cec8c0";
        ctx.fillRect(-3,-174,6,i%5?16:29);
        ctx.restore();
      }
      ctx.textAlign="center";
      ctx.fillStyle=ink;
      ctx.font="900 112px Arial";
      ctx.fillText(seconds+"s",192,225);
      map.needsUpdate=true;
    }
    dial.rotation.set(-.18,.32-p*.64,.18-p*.36);
    const pair=ease(p*2), close=ease((p-.54)/.46);
    const order=[0,1,4,3,6,5,2];
    terms.forEach((obj,i)=>{
      const x=[-5.3,-3.45,-1.85,0,1.85,3.45,5.3];
      obj.position.set(T.MathUtils.lerp(x[i]*.76, [-2,0,2,0,-2,0,2][order[i]],pair)*(1-close),
        -1.05+pair*(order[i]<3?1.13:-1.13), Math.sin(pair*Math.PI)*(i===2?2:i===6?-2:0));
      obj.rotation.x=-.16+close*Math.PI*.5;
      obj.scale.setScalar((.67+pair*.31)*(1-close)*(i===3?1-pair:1)*(i%2 ? .76 : 1));
    });
    result.position.y=-1;
    result.rotation.x=.18-(1-close)*1.4;
    result.scale.setScalar(close*2.1);
    root.rotation.set(travel*.3,travel*-.75,-travel*.17);
  }};
}
