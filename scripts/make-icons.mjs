// One-off: renders the PWA icons into public/icons with Playwright's Chromium. Re-run only if the logo changes.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const out = "public/icons";
mkdirSync(out, { recursive: true });
const page = html => `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent}
.b{width:100vw;height:100vh;display:grid;place-items:center;background:${html.bg};border-radius:${html.radius}}
.g{display:grid;place-items:center;width:${html.inner}vw;height:${html.inner}vw;border-radius:22%;background:#f2a516;color:#0d1530;font:800 ${html.font}vw system-ui,Segoe UI,Arial,sans-serif;line-height:1}
</style><div class="b"><div class="g">G</div></div>`;
const jobs = [
  ["icon-192.png", 192, { bg: "#0d1530", radius: "22%", inner: 62, font: 40 }],
  ["icon-512.png", 512, { bg: "#0d1530", radius: "22%", inner: 62, font: 40 }],
  // Maskable: full-bleed background, logo inside the central safe zone.
  ["icon-maskable-512.png", 512, { bg: "#0d1530", radius: "0", inner: 50, font: 32 }],
  ["apple-touch-icon.png", 180, { bg: "#0d1530", radius: "0", inner: 62, font: 40 }],
];
const browser = await chromium.launch();
for (const [name, size, spec] of jobs) {
  const p = await browser.newPage({ viewport: { width: size, height: size } });
  await p.setContent(page(spec));
  await p.screenshot({ path: `${out}/${name}`, omitBackground: true });
  await p.close();
}
await browser.close();
console.log("icons written");
