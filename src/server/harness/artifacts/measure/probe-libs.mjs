// Day-1 D0 library probe (WP-03). Opt-in dev script: `node src/server/harness/artifacts/measure/probe-libs.mjs [lib]`.
// For each D0 library: (1) smoke-run a tiny real operation under Node, (2) bundle a minimal entry with esbuild
// (node platform, minified) and report bytes, (3) report on-disk bytes of the package folder (what output tracing may copy).
import { build } from "esbuild";
import { createRequire } from "node:module";
import { readdirSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const root = process.cwd();
const dirSize = (d) => {
  let n = 0;
  try {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      n += e.isDirectory() ? dirSize(p) : statSync(p).size;
    }
  } catch {}
  return n;
};
const mb = (b) => (b / 1048576).toFixed(2) + " MB";

const probes = {
  "pdf-lib": `import {PDFDocument,StandardFonts} from "pdf-lib"; export default async()=>{const d=await PDFDocument.create();const f=await d.embedFont(StandardFonts.Helvetica);d.addPage().drawText("hello",{font:f});return (await d.save()).length}`,
  "@react-pdf/renderer": `import React from "react"; import {Document,Page,Text,renderToBuffer} from "@react-pdf/renderer"; export default async()=>{const b=await renderToBuffer(React.createElement(Document,null,React.createElement(Page,null,React.createElement(Text,null,"hello"))));return b.length}`,
  docx: `import {Document,Packer,Paragraph} from "docx"; export default async()=>{const b=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph("hello")]}]}));return b.length}`,
  exceljs: `import ExcelJS from "exceljs"; export default async()=>{const w=new ExcelJS.Workbook();w.addWorksheet("a").addRow(["hello",1]);return (await w.xlsx.writeBuffer()).byteLength}`,
  pptxgenjs: `import PptxGenJS from "pptxgenjs"; export default async()=>{const p=new PptxGenJS();p.addSlide().addText("hello",{x:1,y:1});const b=await p.write({outputType:"nodebuffer"});return b.length}`,
  vega: `import * as vega from "vega"; export default async()=>{const v=new vega.View(vega.parse({width:50,height:50,marks:[{type:"rect",encode:{enter:{x:{value:0},y:{value:0},width:{value:10},height:{value:10}}}}]}),{renderer:"none"});return (await v.toSVG()).length}`,
  "vega-lite": `import * as vl from "vega-lite"; export default async()=>{const s=vl.compile({data:{values:[{a:1,b:2}]},mark:"bar",encoding:{x:{field:"a",type:"ordinal"},y:{field:"b",type:"quantitative"}}}).spec;return JSON.stringify(s).length}`,
  "@resvg/resvg-wasm": `import {initWasm,Resvg} from "@resvg/resvg-wasm"; import {readFileSync} from "node:fs"; export default async()=>{await initWasm(readFileSync("node_modules/@resvg/resvg-wasm/index_bg.wasm"));const r=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');return r.render().asPng().length}`,
  katex: `import katex from "katex"; export default async()=>katex.renderToString("x^2+\\\\frac{a}{b}").length`,
  "quickjs-emscripten": `import {getQuickJS} from "quickjs-emscripten"; export default async()=>{const q=await getQuickJS();const c=q.newContext();const r=c.evalCode("1+2");const v=c.dump(r.value);r.value.dispose();c.dispose();return v}`,
  "tesseract.js": `import * as T from "tesseract.js"; export default async()=>typeof T.createWorker`,
  mammoth: `import mammoth from "mammoth"; export default async()=>typeof mammoth.extractRawText`,
  unpdf: `import {extractText,getDocumentProxy} from "unpdf"; export default async()=>typeof extractText+typeof getDocumentProxy`,
};

const only = process.argv[2];
for (const [name, entry] of Object.entries(probes)) {
  if (only && only !== name) continue;
  const row = { lib: name, pkgDisk: mb(dirSize(join(root, "node_modules", name))) };
  const opts = { stdin: { contents: entry, resolveDir: root, loader: "js" }, bundle: true, platform: "node", write: false, logLevel: "silent", external: ["canvas"] };
  try {
    const r = await build({ ...opts, minify: true, format: "esm" });
    row.minifiedBundle = mb(r.outputFiles[0].contents.length);
  } catch (e) {
    row.minifiedBundle = "esbuild failed: " + String(e.message).split("\n")[0].slice(0, 100);
  }
  const f = join(root, `.probe-${name.replace(/\W/g, "_")}.cjs`);
  try {
    const r = await build({ ...opts, format: "cjs" });
    writeFileSync(f, r.outputFiles[0].text);
    const t0 = performance.now();
    const res = await Promise.race([createRequire(f)(f).default(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout 30s")), 30000))]);
    row.smoke = `ok (${res}) ${(performance.now() - t0).toFixed(0)} ms`;
  } catch (e) {
    row.smoke = "FAIL: " + String(e.message).split("\n")[0].slice(0, 120);
  } finally {
    try { unlinkSync(f); } catch {}
  }
  console.log(JSON.stringify(row));
}
