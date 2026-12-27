import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// One scene unit is 250 m along the route. The toy and buildings are deliberately oversized.
export function createStreet(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, meter: HTMLElement) {
  const renderer = new T.WebGLRenderer({ canvas, context, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0x93daff);
  scene.fog = new T.Fog(0xbce7fa, 9, 24);
  const camera = new T.PerspectiveCamera(35, 1, 0.1, 48);
  const sun = new T.DirectionalLight(0xffefca, 2.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.1, far: 30 });
  sun.shadow.normalBias = 0.015;
  scene.add(new T.HemisphereLight(0xfffaff, 0xf5bdd4, 1.6), sun, sun.target);

  const ink = 0x192633, cream = 0xffedc0, green = 0x007243, gold = 0xffae00, red = 0xd33115;
  const town = new T.Group(), auto = new T.Group();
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
  box(auto, ink, 0, .4, 0, 1.45, .15, 1.06, .06);
  box(auto, green, .42, .68, 0, 1.38, .55, 1.09, .12);
  box(auto, 0x843920, .5, .97, 0, .74, .16, 1.05, .07);
  box(auto, gold, .98, 1.36, 0, .27, 1.08, 1.12, .12);
  box(auto, green, -.78, .86, 0, .63, .66, 1.17, .17);
  box(auto, gold, -.77, 1.17, 0, .64, .11, 1.17, .05);
  box(auto, 0x284c67, -.81, 1.49, 0, .21, .68, 1.09, .09).rotation.z = -.28;
  box(auto, ink, -.95, 1.42, .12, .028, .032, .74, .013).rotation.x = .25;
  box(auto, ink, -.63, 1.12, 0, .05, .05, .93);
  box(auto, cream, .4, .53, .544, 1.03, .04, .035);
  box(auto, gold, .11, 1.87, 0, 2.08, .26, 1.28, .12);
  box(auto, green, -1, .67, 0, .63, .12, .36, .06);
  for (const side of [-1, 1]) {
    box(auto, gold, -.81, 1.49, side * .54, .12, .7, .07, .03).rotation.z = -.28;
    box(auto, cream, -.14, 1.36, side * .53, .054, .95, .054);
    part(auto, new T.TorusGeometry(.12, .023, 8, 24), ink, -1.083, .87, side * .37).rotation.y = Math.PI / 2;
    part(auto, new T.SphereGeometry(.11, 16, 10), cream, -1.08, .87, side * .37);
    box(auto, 0xff8200, -1.083, 1.05, side * .37, .05, .06, .18, .02);
    box(auto, cream, -.88, .5, side * .13, .04, .39, .039).rotation.z = -.15;
    box(auto, red, .70, .68, side * .55, .68, .10, .13, .05);
    box(auto, ink, -.84, 1.37, side * .68, .1, .16, .14, .05);
  }
  for (const [i, color] of [red, cream, 0x234278].entries()) {
    box(auto, color, .33, 2.065 + i * .13, 0, 1.14, .13, .84, .035).rotation.y = (i - 1) * .12;
    box(auto, [green, red, gold][i], .5, 1.11 + i * .105, .14, .59, .1, .72, .025).rotation.y = (i - 1) * .085;
  }
  box(auto, 0x8c3921, .84, 1.26, 0, .12, .56, 1, .05);
  box(auto, ink, -.32, 1.98, 0, .12, .19, .78, .04);
  box(auto, cream, -.38, 1.98, 0, .02, .11, .7);
  box(auto, cream, -1.092, .9, 0, .018, .045, .34);
  box(auto, gold, -1.096, .83, 0, .018, .035, .27);
  box(auto, 0x783411, .5, 2.2, 0, .09, .43, .89, .04);
  scene.add(auto);

  // A painted roadside, clock tower, river crossing and the end of the sample journey.
  box(town, 0x42515a, -12, -.2, 0, 52, .4, 4.5);
  box(town, 0x53b5cf, -12, -.68, -4, 65, .3, 45);
  for (let x = -36; x < 14; x += 1.5) {
    box(town, cream, x, .003, 1, .85, .01, .065);
    box(town, cream, x, .003, -1, .85, .01, .065);
    box(town, gold, x, .045, -2, .75, .1, .34);
    box(town, ink, x + .75, .045, -2, .75, .1, .34);
  }
  for (const x of [-27, 3]) {
    box(town, 0x9bc957, x, -.34, -10, 22, .69, 16);
    box(town, 0x9bc957, x, -.34, 7, 22, .69, 9.5);
  }
  for (let i = 0; i < 20; i++) {
    const x = 10 - i * 2.3;
    const h = 2 + (i * 7 % 9) * .52;
    box(town, [0xc96c44, 0xffb13e, 0xf59a65, 0xfef3cf][i % 4], x, h / 2, -9, 2.3, h, 3);
    box(town, cream, x, h, -9, 2.42, .14, 3.2);
    for (const dx of [-.62, 0, .62]) box(town, 0x426477, x + dx, h - .77, -7.47, .34, .76, .12);
    if ((x < -7 && x > -17) || Math.abs(x + 24) < 2) continue;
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
  const sign = document.createElement("canvas");
  sign.width = 512;
  sign.height = 96;
  const paint = sign.getContext("2d")!;
  paint.fillStyle = "#d52311";
  paint.fillRect(0, 0, 512, 96);
  paint.font = "900 48px Arial";
  paint.fillStyle = "#fff3d6";
  paint.textAlign = "center";
  paint.fillText("GAURAV CLASSES", 256, 66);
  const map = new T.CanvasTexture(sign);
  map.colorSpace = T.SRGBColorSpace;
  const board = new T.Mesh(new T.PlaneGeometry(4.6, .86), new T.MeshBasicMaterial({ map }));
  board.position.set(-24, 2.9, -3.66);
  scene.add(board);

  // Batch stationary scenery by paint colour so moving the camera costs only a few draw calls.
  const batches = new Map<T.Material, T.BufferGeometry[]>();
  for (const child of town.children as T.Mesh<T.BufferGeometry, T.Material>[]) {
    child.updateMatrix();
    const shapes = batches.get(child.material) ?? [];
    shapes.push(child.geometry.applyMatrix4(child.matrix));
    batches.set(child.material, shapes);
  }
  for (const [paint, shapes] of batches) {
    const mesh = new T.Mesh(mergeGeometries(shapes), paint);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }
  let frame = 0;
  let fraction = 0;
  function render() {
    const x = -24 * fraction;
    auto.position.x = x;
    wheels.forEach(wheel => { wheel.rotation.z = -x / .32; });
    const pass = Math.sin(Math.PI * fraction);
    camera.position.set(x - 3.6 + 4.2 * pass + 3.1 * fraction, 2.7 + pass * 1.55, 5.1 + pass * 2 + 1.5 * fraction);
    camera.lookAt(x, 1.25 + .16 * fraction, 0);
    sun.position.set(x - 4, 9, 4);
    sun.target.position.x = x;
    renderer.render(scene, camera);
  }
  const resize = new ResizeObserver(() => {
    if (!canvas.clientHeight) return;
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.fov = Math.max(33, 36 / camera.aspect);
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(canvas);
  return {
    drive(speed: number) {
      cancelAnimationFrame(frame);
      const start = performance.now();
      const minutes = 360 / speed;
      function advance(time: number) {
        fraction = Math.min(1, Math.max(0, time - start) / (minutes * 180));
        meter.textContent = (fraction * 6).toFixed(1) + " km · " + Math.round(fraction * minutes) + " min";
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
      board.material.dispose();
      map.dispose();
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
