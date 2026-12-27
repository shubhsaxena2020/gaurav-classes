import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// One scene unit is 250 m along the route. The toy and buildings are deliberately oversized.
export function createStreet(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, meter?: HTMLElement) {
  const renderer = new T.WebGLRenderer({ canvas, context, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0x98dafa);
  scene.fog = new T.Fog(0xffedda, 10, 29);
  const camera = new T.PerspectiveCamera(35, 1, 0.1, 48);
  const sun = new T.DirectionalLight(0xffe2ae, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.1, far: 30 });
  sun.shadow.normalBias = 0.015;
  scene.add(new T.HemisphereLight(0xfffaff, 0xf5b4a1, 1.65), sun, sun.target);

  const ink = 0x192633, cream = 0xffedc0, green = 0x007243, gold = 0xffae00, red = 0xd33115;
  const town = new T.Group(), auto = new T.Group(), body = new T.Group();
  const materials = new Map<number, T.MeshStandardMaterial>();
  function part(parent: T.Group, shape: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    if (!materials.has(color)) materials.set(color, new T.MeshStandardMaterial({ color, roughness: .55 }));
    const mesh = new T.Mesh(shape, materials.get(color));
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  function box(parent: T.Group, color: number, x: number, y: number, z: number, w: number, h: number, d: number, radius = 0) {
    return part(parent, radius ? new RoundedBoxGeometry(w, h, d, 2, radius) : new T.BoxGeometry(w, h, d), color, x, y, z);
  }

  // Paint the lettering on the model so that signs turn and recede with the camera.
  const labels: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>[] = [];
  function label(parent: T.Object3D, text: string, fill: string, ink: string, x: number, y: number, z: number, w: number, h: number, angle = 0) {
    const sign = document.createElement("canvas");
    sign.width = 512;
    sign.height = Math.round(512 * h / w);
    const paint = sign.getContext("2d")!;
    paint.fillStyle = fill;
    paint.fillRect(0, 0, 512, sign.height);
    paint.font = `900 ${Math.round(sign.height * .78)}px Arial`;
    paint.fillStyle = ink;
    paint.textAlign = "center";
    paint.fillText(text, 256, sign.height * .77, 472);
    const map = new T.CanvasTexture(sign);
    map.colorSpace = T.SRGBColorSpace;
    const board = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map }));
    board.position.set(x, y, z);
    board.rotation.y = angle;
    labels.push(board);
    parent.add(board);
  }

  // The three wheels sit below the chassis. The front fork and passenger bench are visible through the sides.
  const wheels = [[-.89, 0], [.73, -.56], [.73, .56]].map(([x, z]) => {
    const wheel = new T.Group();
    wheel.position.set(x, .32, z);
    part(wheel, new T.TorusGeometry(.22, .10, 12, 32), ink, 0, 0, 0);
    part(wheel, new T.CylinderGeometry(.16, .16, .21, 24), cream, 0, 0, 0).rotation.x = Math.PI / 2;
    part(wheel, new T.TorusGeometry(.125, .014, 6, 20), ink, 0, 0, .109);
    for (let i = 0; i < 3; i++) box(wheel, ink, 0, 0, .11, .24, .018, .02).rotation.z = i * Math.PI / 3;
    part(wheel, new T.SphereGeometry(.065, 12, 8), gold, 0, 0, .121);
    auto.add(wheel);
    return wheel;
  });
  box(body, ink, 0, .4, 0, 1.45, .15, 1.06, .06);
  box(body, green, .42, .68, 0, 1.38, .55, 1.09, .12);
  box(body, 0x843920, .5, .97, 0, .74, .16, 1.05, .07);
  box(body, gold, .98, 1.36, 0, .27, 1.08, 1.12, .12);
  box(body, green, -.78, .86, 0, .63, .66, 1.17, .17);
  box(body, gold, -.77, 1.17, 0, .64, .11, 1.17, .05);
  box(body, 0x284c67, -.81, 1.49, 0, .21, .68, 1.09, .09).rotation.z = -.28;
  box(body, ink, -.95, 1.42, .12, .028, .032, .74, .013).rotation.x = .25;
  box(body, ink, -.63, 1.12, 0, .05, .05, .93);
  box(body, cream, .4, .53, .544, 1.03, .04, .035);
  box(body, gold, .11, 1.87, 0, 2.08, .26, 1.28, .12);
  box(body, green, -1, .67, 0, .63, .12, .36, .06);
  for (const side of [-1, 1]) {
    box(body, gold, -.81, 1.49, side * .54, .12, .7, .07, .03).rotation.z = -.28;
    box(body, cream, -.14, 1.36, side * .53, .054, .95, .054);
    part(body, new T.TorusGeometry(.12, .023, 8, 24), ink, -1.083, .87, side * .37).rotation.y = Math.PI / 2;
    part(body, new T.SphereGeometry(.11, 16, 10), cream, -1.08, .87, side * .37);
    box(body, 0xff8200, -1.083, 1.05, side * .37, .05, .06, .18, .02);
    box(body, cream, -.88, .5, side * .13, .04, .39, .039).rotation.z = -.15;
    box(body, red, .70, .68, side * .55, .68, .10, .13, .05);
    box(body, ink, -.84, 1.37, side * .68, .1, .16, .14, .05);
  }
  for (const [i, color] of [red, cream, 0x234278].entries()) {
    box(body, color, .33, 2.065 + i * .13, 0, 1.14, .13, .84, .035).rotation.y = (i - 1) * .12;
    box(body, [green, red, gold][i], .5, 1.11 + i * .105, .14, .59, .1, .72, .025).rotation.y = (i - 1) * .085;
  }
  box(body, 0x8c3921, .84, 1.26, 0, .12, .56, 1, .05);
  box(body, ink, -.32, 1.98, 0, .12, .19, .78, .04);
  box(body, cream, -.38, 1.98, 0, .02, .11, .7);
  box(body, cream, -1.092, .9, 0, .018, .045, .34);
  box(body, gold, -1.096, .83, 0, .018, .035, .27);
  box(body, 0x783411, .5, 2.2, 0, .09, .43, .89, .04);
  // A painted mudguard, visor, lamps, brass rails and pages under the book covers.
  const brass = 0xe8820c;
  box(body, ink, .09, 1.765, 0, 2.06, .068, 1.3, .032);
  box(body, gold, -.94, 1.79, 0, .32, .07, 1.23, .034).rotation.z = .15;
  box(body, gold, -.28, 2.09, 0, .18, .23, .89, .055);
  box(body, brass, -1.095, .65, 0, .073, .072, 1.13, .035);
  box(body, green, -.94, .6, 0, .86, .13, .38, .06);
  box(body, ink, -.4, .86, 0, .34, .12, .87, .055);
  for (const side of [-1, 1]) {
    box(body, brass, .37, .46, side * .605, 1.56, .045, .045);
    box(body, green, .81, 1.38, side * .56, .055, .79, .055);
    box(body, brass, -.78, .74, side * .578, .46, .045, .04);
    box(body, ink, -.85, 1.31, side * .61, .048, .048, .23);
    part(body, new T.TorusGeometry(.12, .015, 8, 24), gold, -1.105, .87, side * .37).rotation.y = Math.PI / 2;
    for (let i = 0; i < 3; i++) {
      box(body, cream, .33, 2.065 + i * .13, side * .42, 1.04, .074, .012).rotation.y = (i - 1) * .12;
    }
  }
  box(body, brass, .5, 2.4, 0, .09, .035, .89);
  label(auto, "KANPUR", "#ffcd35", "#351908", -.375, 2.09, 0, .81, .185, -Math.PI / 2);
  label(auto, "GC", "#006335", "#fff5d7", -1.106, .95, 0, .36, .21, -Math.PI / 2);
  label(auto, "MATHS", "#163571", "#fff5d7", .14, 2.325, .47, .53, .117, .12);
  // Ground the wheels even when the sun falls directly behind the body.
  const shade = document.createElement("canvas");
  shade.width = shade.height = 128;
  const brush = shade.getContext("2d")!;
  const fade = brush.createRadialGradient(64, 64, 14, 64, 64, 64);
  fade.addColorStop(0, "#160919ab");
  fade.addColorStop(1, "#16091900");
  brush.fillStyle = fade;
  brush.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(new T.PlaneGeometry(3.7, 2.1),
    new T.MeshBasicMaterial({ map: new T.CanvasTexture(shade), transparent: true, depthWrite: false }));
  shadow.position.y = .015;
  shadow.rotation.x = -Math.PI / 2;
  auto.add(shadow);
  scene.add(auto);

  // A painted roadside, clock tower, river crossing and the end of the sample journey.
  box(town, 0x394755, -12, -.2, 0, 74, .4, 4.5);
  box(town, 0x20b6c5, -12, -.68, -4, 65, .3, 45);
  for (let i = 0; i < 72; i++) {
    box(town, i % 3 ? 0x7ee3da : cream, -8 - (i * 37 % 100) / 12, -.52, -3 - (i * 11 % 45) * .21, .18 + i % 6 * .09, .015, .054);
  }
  for (let x = -42; x < 22; x += 1.5) {
    box(town, cream, x, .003, 1, .85, .01, .065);
    box(town, cream, x, .003, -1, .85, .01, .065);
    box(town, gold, x, .045, -2, .75, .1, .34);
    box(town, ink, x + .75, .045, -2, .75, .1, .34);
    box(town, gold, x, .045, 2.14, .75, .1, .22);
    box(town, ink, x + .75, .045, 2.14, .75, .1, .22);
  }
  for (const x of [-27, 3]) {
    box(town, 0x9bc957, x, -.34, -10, 22, .69, 15.9);
    box(town, 0x9bc957, x, -.34, 7, 22, .69, 9.5);
  }
  for (const x of [-41, 18]) {
    box(town, 0x9bc957, x, -.34, -10, 9, .69, 15.9);
    box(town, 0x9bc957, x, -.34, 7, 9, .69, 9.5);
    for (let i = -4; i < 5; i++) {
      const height = 3 + (i * i % 7) * .72;
      box(town, i % 2 ? 0xe86a3d : 0xffc372, x, height / 2, i * 2.3, 2, height, 2.3);
      box(town, cream, x, height, i * 2.3, 2.2, .14, 2.4);
      for (const z of [-.56, .56]) box(town, 0x426477, x - 1, height - .85, i * 2.3 + z, .14, .95, .58);
      part(town, new T.DodecahedronGeometry(1.35, 1), 0x659b36, x - 2.35, .9, i * 2.3);
    }
  }
  for (let i = -4; i <= 4; i++) box(town, cream, -21.5, .014, i * .42, 1.3, .008, .21);
  for (let i = 0; i < 20; i++) {
    const x = 10 - i * 2.3;
    const h = 2 + (i * 7 % 9) * .52;
    const river = x < -7 && x > -17;
    if (river) {
      // Steps down to the water on the far bank.
      for (let j = 0; j < 6; j++) box(town, j % 2 ? 0xf7b56e : 0xe68349, x, -.46 + j * .15, -10 - j * .35, 2.31, .2, .38);
      const dome = i % 2 ? 0xf88a38 : 0xe34f28;
      box(town, 0xffd080, x, 1.1, -13, 2.29, 2.25, 2.2);
      box(town, cream, x, 2.2, -13, 2.39, .14, 2.3);
      part(town, new T.SphereGeometry(1, 20, 12), dome, x, 2.2, -13).scale.y = i % 2 ? 1 : 1.65;
      part(town, new T.ConeGeometry(.13, 1.6, 8), gold, x, i % 2 ? 3.1 : 3.64, -13);
      for (const dx of [-.7, 0, .7]) box(town, 0x9e401e, x + dx, 1.1, -11.89, .4, 1.53, .08);
      continue;
    }
    box(town, [0xc96c44, 0xffb13e, 0xf59a65, 0xfef3cf][i % 4], x, h / 2, -9, 2.3, h, 3);
    box(town, cream, x, h, -9, 2.42, .14, 3.2);
    for (const dx of [-.62, 0, .62]) box(town, 0x426477, x + dx, h - .77, -7.47, .34, .76, .12);
    box(town, cream, x, h - 1.24, -7.44, 2.3, .08, .23);
    if (i % 2) {
      part(town, new T.CylinderGeometry(.35, .35, .73, 12), 0x3b5368, x, h + .44, -9);
      box(town, ink, x, h + .8, -9, .45, .11, .45);
    }
    if (Math.abs(x + 24) < 2.5) continue;
    const height = 1.3 + i % 3 * .33;
    box(town, 0x764428, x, .85, -3.2, .17, 1.7, .17);
    part(town, new T.DodecahedronGeometry(.76, 1), i % 2 ? 0x29864b : 0x6bae24, x, height, -3.2).scale.y = 1.45;
  }
  box(town, 0xc6542b, -4, 2.4, -5, 1.68, 4.8, 1.68);
  for (const y of [1.6, 3.1, 4.8]) box(town, cream, -4, y, -5, 1.89, .16, 1.89);
  part(town, new T.ConeGeometry(1.36, 1.6, 4), green, -4, 5.65, -5).rotation.y = Math.PI / 4;
  part(town, new T.CylinderGeometry(.6, .6, .14, 36), cream, -4, 4, -4.15).rotation.x = Math.PI / 2;
  box(town, ink, -4, 4.19, -4.06, .059, .42, .03);
  box(town, ink, -3.86, 4, -4.06, .3, .06, .03);
  for (let i = 0; i <= 8; i++) {
    box(town, red, -8 - i, .6, -2, .1, 1.2, .1);
    if (i < 8) box(town, red, -8.5 - i, .62, -2, .08, 1.55, .08).rotation.z = i % 2 ? .72 : -.72;
  }
  box(town, red, -12, 1.2, -2, 8.2, .12, .14);
  box(town, cream, -24, 1.8, -4.7, 4.8, 3.6, 2);
  box(town, red, -24, 3.65, -4.7, 5.1, .27, 2.2);
  for (const x of [-25.6, -24, -22.4]) box(town, green, x, 1.01, -3.64, 1, 2, .15);
  label(scene, "GAURAV CLASSES", "#d52311", "#fff3d6", -24, 2.9, -3.66, 4.6, .86);
  box(town, red, -24, 2.34, -3.51, 4.86, .1, .51);
  for (let i = 0; i < 12; i++) box(town, cream, -26.2 + i * .4, 2.34, -3.5, .2, .11, .53);
  for (const x of [-24.81, -23.19]) box(town, gold, x, 1, -3.56, .13, 2, .12);
  box(town, 0xea5136, -10, -.32, -6, 2, .38, .66);
  box(town, cream, -10, -.13, -6, 2.21, .08, .74);
  box(town, ink, -10, .54, -6, .049, 1.4, .049);
  part(town, new T.ConeGeometry(.49, 1.12, 3), gold, -10.34, .58, -6).scale.z = .1;
  for (const x of [-19, 1.65]) {
    box(town, ink, x, 1.3, -2.5, .08, 2.6, .08);
    box(town, green, x, 2.6, -2.5, 2.42, .8, .1);
    label(scene, x < 0 ? "← CLASS" : "KANPUR", "#005747", "#fff5d7", x, 2.6, -2.44, 2.31, .72);
  }
  for (let i = 0; i < 10; i++) {
    const x = -32 + i * 4.2;
    for (let j = 0; j < 3; j++) {
      part(town, new T.SphereGeometry(j === 1 ? 1.5 : 1, 12, 8), 0xfff9e9, x + j, 5.7 + i % 3, -15).scale.y = .6;
    }
  }

  // Batch the body separately so the wheels can roll while the city stays still.
  function batch(group: T.Group, parent: T.Object3D) {
    const batches = new Map<T.Material, T.BufferGeometry[]>();
    for (const child of group.children as T.Mesh<T.BufferGeometry, T.Material>[]) {
      child.updateMatrix();
      const shapes = batches.get(child.material) ?? [];
      const geo = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry;
      shapes.push(geo.applyMatrix4(child.matrix));
      batches.set(child.material, shapes);
    }
    for (const [paint, shapes] of batches) {
      const mesh = new T.Mesh(mergeGeometries(shapes), paint);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
    }
  }
  batch(town, scene);
  batch(body, auto);
  let frame = 0;
  let fraction = 0;
  function render() {
    const x = -24 * fraction;
    auto.position.x = x;
    wheels.forEach(wheel => { wheel.rotation.z = -x / .32; });
    const pass = Math.sin(Math.PI * fraction);
    const angle = -.86 + .71 * fraction + .52 * Math.sin(2 * Math.PI * fraction);
    const radius = 6.35 + .75 * pass + 2.05 * fraction;
    camera.position.set(x + radius * Math.sin(angle), 2.5 + pass * 1.65 + fraction * 1.22, radius * Math.cos(angle));
    camera.lookAt(x, 1.22 + .54 * fraction, 0);
    sun.position.set(x - 4, 9, 4);
    sun.target.position.x = x;
    renderer.render(scene, camera);
  }
  const resize = new ResizeObserver(() => {
    if (!canvas.clientHeight) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6, 1650 / canvas.clientWidth));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.fov = Math.max(36, 36 / camera.aspect);
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(canvas);
  return {
    seek(progress: number) {
      fraction = progress;
      render();
    },
    drive(speed: number) {
      if (!meter) return;
      const counter = meter;
      cancelAnimationFrame(frame);
      const start = performance.now();
      const minutes = 360 / speed;
      function advance(time: number) {
        fraction = Math.min(1, Math.max(0, time - start) / (minutes * 180));
        counter.textContent = (fraction * 6).toFixed(1) + " km · " + Math.round(fraction * minutes) + " min";
        render();
        if (fraction < 1) frame = requestAnimationFrame(advance);
      }
      frame = requestAnimationFrame(advance);
    },
    dispose() {
      resize.disconnect();
      cancelAnimationFrame(frame);
      scene.traverse(child => { if (child instanceof T.Mesh) child.geometry.dispose(); });
      materials.forEach(material => material.dispose());
      shadow.material.map?.dispose();
      shadow.material.dispose();
      labels.forEach(board => {
        board.material.map?.dispose();
        board.material.dispose();
      });
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
