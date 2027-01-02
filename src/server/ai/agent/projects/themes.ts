import type { Spec } from "./author";

export type Theme = {
  family: Spec["design"];
  ink: string;
  accent: string;
  tint: string;
  soft: string;
  body: string;
};
const families = {
  exam: { ink: "#14284B", accent: "#F2A516", tint: "#EDF1F8", soft: "#FDF1DA" },
  studio: { ink: "#3B2463", accent: "#25A895", tint: "#F1EEF8", soft: "#FDEEE8" },
  classic: { ink: "#14463F", accent: "#C4583F", tint: "#EFF4EE", soft: "#FAF0E2" },
};
const channels = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
export const luminance = (c: string) => {
  const [r, g, b] = channels(c);
  return 0.2126 * r ** 2.2 + 0.7152 * g ** 2.2 + 0.0722 * b ** 2.2;
};
export function theme(spec: Spec): Theme {
  const t = families[spec.design];
  // A chosen colour replaces the main ink only when white type still reads on it; covers always use it.
  const ink = spec.colour && luminance(spec.colour) < 0.2 ? spec.colour : t.ink;
  return { family: spec.design, ...t, ink, body: "#1D2430" };
}
