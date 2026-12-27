import * as T from "three";
import { centre } from "./centre";
import { print } from "./paper";

export function pencil() {
  const body = new T.Group();
  const chrome = new T.MeshStandardMaterial({ color: 0xc4c8c8, metalness: .48, roughness: .26 });
  const dark = new T.MeshStandardMaterial({ color: 0x353441, roughness: .32 });
  function round(start: number, end: number, r1: number, r2: number, material: T.Material) {
    const part = new T.Mesh(new T.CylinderGeometry(r2, r1, end - start, 48), material);
    part.rotation.z = -Math.PI / 2;
    part.position.x = (start + end) / 2;
    body.add(part);
  }
  round(0, .41, .013, .087, dark);
  const wood = print(256, 256);
  wood.ctx.fillStyle = "#efbd89";
  wood.ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 500; i++) {
    wood.ctx.fillStyle = i % 2 ? "#86482718" : "#fff5b620";
    wood.ctx.fillRect(Math.random() * 256, Math.random() * 256, Math.random() * 3, 85);
  }
  // Each flat is cut by the same cone. Their intersections make the curved paint boundary.
  const radius = .355, apothem = radius * Math.cos(Math.PI / 6);
  for (let side = 0; side < 6; side++) {
    const { ctx, map } = print(1536, 80);
    ctx.fillStyle = side === 5 || side === 2 ? "#16274e" : "#ffad12";
    ctx.fillRect(0, 0, 1536, 80);
    for (let i = 0; i < 1700; i++) {
      ctx.fillStyle = i % 2 ? "#873a000a" : "#fff9cc0a";
      ctx.fillRect(Math.random() * 1536, Math.random() * 80, Math.random() * 180, Math.random() * 1.8);
    }
    ctx.fillStyle = "#fff6a2";
    ctx.fillRect(0, 0, 1536, 3);
    ctx.fillStyle = "#61280077";
    ctx.fillRect(0, 76, 1536, 4);
    if (!side) {
      ctx.font = "900 52px Arial";
      ctx.letterSpacing = "7px";
      const stamp = "★  " + centre.name.toUpperCase() + "  ★";
      ctx.fillStyle = "#ffe593";
      ctx.fillText(stamp, 250, 63);
      const foil = ctx.createLinearGradient(0, 15, 0, 62);
      ["#3c260d", "#704d07", "#31200c", "#6d460c"].forEach((c, i) => foil.addColorStop(i / 3, c));
      ctx.fillStyle = foil;
      ctx.fillText(stamp, 249, 60);
      ctx.font = "bold 39px Arial";
      ctx.fillText("HB  •  2", 1210, 55);
    }
    ctx.fillStyle = "#122144";
    ctx.fillRect(1460,0,36,80);
    ctx.fillRect(1507,0,10,80);
    const geometry = new T.PlaneGeometry(1, 1, 2, 24);
    const cone = geometry.clone();
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) * radius;
      const z = apothem - Math.max(0, Math.abs(y) - .16) * .52;
      const cut = .4 + (Math.hypot(y, z) - .086) / .168;
      const u = pos.getX(i) + .5;
      const x = T.MathUtils.lerp(cut, 8.24, u);
      pos.setXYZ(i, x, y, z);
      geometry.attributes.uv.setX(i, (x - 1.69) / 6.55);
      const k = T.MathUtils.lerp(.086 / Math.hypot(y, z), 1, u);
      cone.attributes.position.setXYZ(i, T.MathUtils.lerp(.4, cut, u), y * k, z * k);
      cone.attributes.uv.setXY(i, i / pos.count, u);
    }
    geometry.computeVertexNormals();
    const face = new T.Mesh(geometry, new T.MeshStandardMaterial({ map, roughness: .32 }));
    face.rotation.x = side * Math.PI / 3;
    cone.computeVertexNormals();
    const shaving = new T.Mesh(cone, new T.MeshStandardMaterial({ map:wood.map }));
    shaving.rotation.x = face.rotation.x;
    body.add(face, shaving);
  }
  round(8.18, 8.98, .36, .36, chrome);
  for (const x of [8.2, 8.27, 8.36, 8.78, 8.87, 8.96]) {
    round(x, x + .028, .365, .37, dark);
    round(x + .028, x + .064, .379, .373, chrome);
  }
  const rubber = new T.MeshStandardMaterial({ color: 0xeb5962, roughness: .88 });
  round(8.97, 9.53, .344, .344, rubber);
  round(9.53, 9.6, .344, .30, rubber);
  return body;
}
