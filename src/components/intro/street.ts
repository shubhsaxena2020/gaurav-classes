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
  // A tiny studio panorama gives the windscreen and metalwork moving reflections
  // without rendering a second view of the street every frame.
  const sky = document.createElement("canvas");
  sky.width = 512;
  sky.height = 256;
  const light = sky.getContext("2d")!;
  const horizon = light.createLinearGradient(0, 0, 0, 256);
  horizon.addColorStop(0, "#6991c6");
  horizon.addColorStop(.43, "#fff9ef");
  horizon.addColorStop(.5, "#ffbd7b");
  horizon.addColorStop(.51, "#392135");
  horizon.addColorStop(1, "#b39076");
  light.fillStyle = horizon;
  light.fillRect(0, 0, 512, 256);
  for (let x = 12; x < 512; x += 64) {
    light.fillStyle = "#362537";
    light.fillRect(x, 69, 28, 66);
    light.fillStyle = "#ffffff";
    light.fillRect(x + 27, 40, 10, 85);
  }
  const reflections = new T.CanvasTexture(sky);
  reflections.mapping = T.EquirectangularReflectionMapping;
  reflections.colorSpace = T.SRGBColorSpace;
  const chrome = 0xd8d5cf, glass = 0x243549, lamp = 0xffe2a1, enamel = 0x005134;
  const windshield = document.createElement("canvas");
  windshield.width = 256;
  windshield.height = 128;
  const pane = windshield.getContext("2d")!;
  const glint = pane.createLinearGradient(0, 0, 226, 64);
  for (const [stop, color] of [
    [0, "#2b2025"], [.14, "#9aafc8"], [.18, "#f9efdd"], [.2, "#899bb1"],
    [.36, "#544646"], [.63, "#2b2431"], [.73, "#8398ae"], [.76, "#fff5e0"],
    [.82, "#c4cbde"], [.84, "#675f69"], [1, "#302635"],
  ] as const) glint.addColorStop(stop, color);
  pane.fillStyle = glint;
  pane.fillRect(0, 0, 256, 128);
  const tint = new T.CanvasTexture(windshield);
  tint.colorSpace = T.SRGBColorSpace;
  const materials = new Map<number, T.MeshStandardMaterial>();
  function part(parent: T.Group, shape: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const finish = parent !== town && color === green ? enamel : color;
    if (!materials.has(finish)) {
      const paint = new T.MeshStandardMaterial({ color: finish, roughness: .55 });
      if ([chrome, glass, enamel].includes(finish)) {
        paint.envMap = reflections;
        paint.metalness = finish === chrome ? .93 : finish === glass ? .55 : .22;
        paint.roughness = finish === enamel ? .24 : .13;
        paint.envMapIntensity = finish === chrome ? 1.45 : .7;
      }
      if (finish === glass) {
        paint.color.setHex(0xffffff);
        paint.map = tint;
        paint.emissiveMap = tint;
        paint.emissive.setHex(0x979797);
      }
      if (finish === lamp) paint.emissive.setHex(0xffb551).multiplyScalar(.65);
      materials.set(finish, paint);
    }
    const mesh = new T.Mesh(shape, materials.get(finish));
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
    const badge = text === "GC";
    paint.font = badge ? `italic 900 ${Math.round(sign.height * .74)}px Georgia` :
      `900 ${Math.round(sign.height * .78)}px ${parent === auto ? "Georgia" : "Arial"}`;
    paint.fillStyle = ink;
    paint.textAlign = "center";
    paint.fillText(text, 256, sign.height * .77, badge ? 418 : 472);
    if (badge) {
      paint.font = "62px Arial";
      paint.fillText("★ ★ ★ ★", 256, 60);
      paint.beginPath();
      paint.moveTo(54, sign.height);
      paint.quadraticCurveTo(118, sign.height * .76, 452, sign.height * .81);
      paint.quadraticCurveTo(390, sign.height * .93, 54, sign.height);
      paint.fill();
    }
    const map = new T.CanvasTexture(sign);
    map.colorSpace = T.SRGBColorSpace;
    const board = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map, transparent: badge }));
    board.position.set(x, y, z);
    board.rotation.y = angle;
    labels.push(board);
    parent.add(board);
  }

  // Share one set of buffers and draw the tyre, rim and hub once each per wheel.
  const parts = new T.Group(), assembledWheel = new T.Group();
  part(parts, new T.TorusGeometry(.22, .10, 12, 32), ink, 0, 0, 0);
  part(parts, new T.CylinderGeometry(.16, .16, .21, 24), chrome, 0, 0, 0).rotation.x = Math.PI / 2;
  part(parts, new T.TorusGeometry(.125, .014, 6, 20), ink, 0, 0, .109);
  for (let i = 0; i < 3; i++) box(parts, ink, 0, 0, .11, .24, .018, .02).rotation.z = i * Math.PI / 3;
  part(parts, new T.SphereGeometry(.065, 12, 8), gold, 0, 0, .121);
  batch(parts, assembledWheel);
  const wheels = [[-.89, 0], [.73, -.56], [.73, .56]].map(([x, z]) => {
    const wheel = assembledWheel.clone();
    wheel.position.set(x, .32, z);
    auto.add(wheel);
    return wheel;
  });
  box(body, ink, 0, .4, 0, 1.45, .15, 1.06, .06);
  box(body, green, .42, .68, 0, 1.38, .55, 1.09, .12);
  box(body, 0xa04720, .5, .97, 0, .74, .16, 1.05, .07);
  box(body, gold, .98, 1.36, 0, .27, 1.08, 1.12, .12);
  box(body, green, -.78, .86, 0, .63, .66, 1.17, .17);
  box(body, gold, -.77, 1.17, 0, .64, .11, 1.17, .05);
  box(body, ink, -.805, 1.49, 0, .21, .68, 1.09, .09).rotation.z = -.28;
  box(body, glass, -.829, 1.49, 0, .205, .587, .999, .083).rotation.z = -.28;
  const wiper = box(body, ink, -.969, 1.41, .16, .028, .026, .65, .012);
  wiper.rotation.order = "ZXY";
  wiper.rotation.set(-.37, 0, -.28);
  box(body, ink, -.63, 1.12, 0, .05, .05, .93);
  box(body, cream, .4, .53, .544, 1.03, .04, .035);
  box(body, gold, .11, 1.87, 0, 2.08, .26, 1.28, .12);
  const guard = part(body, new T.CylinderGeometry(.39, .39, .36, 32, 1, true, -1.35, 2.7), chrome, -.89, .32, 0);
  guard.rotation.x = -Math.PI / 2;
  for (const side of [-1, 1]) {
    box(body, gold, -.81, 1.49, side * .54, .12, .7, .07, .03).rotation.z = -.28;
    box(body, chrome, -.14, 1.36, side * .53, .045, .95, .045);
    part(body, new T.TorusGeometry(.12, .026, 8, 24), chrome, -1.106, .87, side * .37).rotation.y = Math.PI / 2;
    part(body, new T.SphereGeometry(.114, 20, 12), lamp, -1.11, .87, side * .37).scale.x = .53;
    box(body, ink, -1.081, 1.05, side * .37, .072, .091, .22, .03);
    box(body, 0xff8200, -1.105, 1.05, side * .37, .066, .064, .18, .02);
    box(body, chrome, -.88, .5, side * .13, .04, .39, .039).rotation.z = -.15;
    const fender = part(body, new T.TorusGeometry(.36, .043, 10, 28, Math.PI), red, .73, .32, side * .573);
    fender.scale.z = 2.55;
    part(body, new T.TorusGeometry(.39, .014, 6, 28, 2.7), chrome, -.89, .32, side * .18).rotation.z = .22;
    box(body, chrome, -.88, 1.36, side * .66, .034, .36, .034).rotation.x = side * .7;
    part(body, new T.SphereGeometry(.094, 16, 12), chrome, -.88, 1.50, side * .78).scale.x = .59;
  }
  // The same four bound volumes and buckled strap as the painted auto.
  const navy = 0x162d5b, leather = 0x782d15, brass = 0xe8820c;
  for (const [i, color] of [gold, red, cream, navy].entries()) {
    const y = 2.073 + i * .146;
    const angle = [-.07, .035, -.045, .085][i];
    const cover = box(body, color, .37, y, 0, 1.28, .146, .85, .035);
    cover.rotation.y = angle;
    const pages = box(body, cream, .37, y, 0, .012, .095, .76);
    pages.rotation.y = angle;
    pages.translateX(-.642);
    for (const edge of [-.54, -.51, .51, .54]) {
      const band = box(body, gold, .37, y, 0, .013, .115, .008);
      band.rotation.y = angle;
      band.translateX(edge).translateZ(.426);
    }
  }
  for (const [i, color] of [green, red, navy].entries()) {
    box(body, color, .48, 1.12 + i * .119, .14, .65, .118, .73, .028).rotation.y = (i - 1) * .085;
  }
  box(body, 0x8c3921, .84, 1.26, 0, .12, .56, 1, .05);
  box(body, leather, .62, 2.585, 0, .105, .035, .97, .017);
  box(body, leather, -.385, 2.09, 0, .13, .252, .91, .055);
  box(body, ink, .09, 1.765, 0, 2.06, .068, 1.3, .032);
  box(body, gold, -.94, 1.79, 0, .32, .07, 1.23, .034).rotation.z = .15;
  box(body, red, -1.066, 1.107, 0, .045, .03, 1.04, .014);
  box(body, cream, -1.074, 1.088, 0, .045, .014, 1.04);
  box(body, ink, -.4, .86, 0, .34, .12, .87, .055);
  for (const side of [-1, 1]) {
    box(body, chrome, -.04, .46, side * .55, .79, .044, .044);
    box(body, green, .81, 1.38, side * .56, .055, .79, .055);
    box(body, red, -.78, .731, side * .578, .443, .026, .024);
    box(body, cream, -.78, .747, side * .578, .443, .014, .024);
    box(body, red, -.78, 1.1, side * .58, .47, .031, .02);
    box(body, cream, -.78, 1.08, side * .58, .47, .013, .02);
    box(body, red, .42, .856, side * .544, 1.21, .037, .024);
    box(body, cream, .42, .878, side * .544, 1.21, .014, .024);
    box(body, chrome, .32, 2.12, side * .532, 1.58, .026, .026);
    for (const x of [-.45, -.12, .84, 1.09]) {
      box(body, chrome, x, 2.05, side * .532, .025, .16, .025);
    }
    box(body, leather, .62, 2.29, side * .467, .105, .608, .036, .016);
    box(body, brass, .62, 2.444, side * .49, .138, .118, .022, .011);
    box(body, leather, .62, 2.444, side * .504, .1, .078, .012);
  }
  // Small hand-painted petals on both panels, following the art on the hero.
  for (const [x, y, z] of [[-.78, .785, .589], [.14, .553, .549]]) {
    for (const i of [-2, -1, 0, 1, 2]) {
      const petal = part(body, new T.SphereGeometry(.026, 8, 6), i % 2 ? red : cream, x, y, z);
      petal.scale.set(.72, 2.45, .28);
      petal.rotation.z = i * .61;
      petal.translateY(.097);
    }
    part(body, new T.SphereGeometry(.027, 8, 6), gold, x, y, z).scale.z = .32;
  }
  label(auto, "KANPUR", "#ffebbc", "#114330", -.451, 2.09, 0, .837, .19, -Math.PI / 2);
  label(auto, "GC", "transparent", "#fff0ba", -1.106, .932, 0, .41, .31, -Math.PI / 2);
  label(auto, "MATHS", "#162d5b", "#fff5d7", .18, 2.511, .447, .53, .12, .085);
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
      reflections.dispose();
      tint.dispose();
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
