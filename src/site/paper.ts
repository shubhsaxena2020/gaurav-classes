import * as T from "three";

export const ink = "#101f45", red = "#d92032", paper = "#faf9f4";

export function print(width = 1024, height = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  return { ctx, map };
}

export function shadow(width: number, height: number) {
  const { ctx, map } = print(128, 128);
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "#1c142762");
  gradient.addColorStop(.48, "#2214262c");
  gradient.addColorStop(1, "#30152000");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  return new T.Mesh(new T.PlaneGeometry(width, height), new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false }));
}

export const unit = (t: number) => Math.max(0, Math.min(t, 1));
export function ease(t: number) {
  const x = unit(t);
  return x * x * (3 - 2 * x);
}

export type Beat = {
  root: T.Group;
  update: (progress: number, travel: number, phone: boolean, dt: number) => boolean | void;
};
