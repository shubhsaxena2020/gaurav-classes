import { chromium } from "@playwright/test";
const sites = [["https://restaurant-ms-sable.vercel.app","owner@kesar.demo","Owner@2026"],["https://furniture-ms-one.vercel.app",process.env.FE,process.env.FP]];
const b = await chromium.launch();
for (const [B,e,p] of sites) { if(!e) continue;
  for (let i=0;i<2;i++){ const ctx = await b.newContext(); const page = await ctx.newPage();
  const t = Date.now(); await page.goto(B + "/login", { waitUntil: "domcontentloaded", timeout: 60000 }); const t1=Date.now()-t;
  await page.getByLabel(/email|login|mobile|phone/i).first().fill(e); await page.getByLabel(/password/i).first().fill(p);
  const t2=Date.now(); await page.getByRole("button", { name: /sign in|log in/i }).first().click();
  await page.waitForURL(u => !u.pathname.startsWith("/login"), { timeout: 40000, waitUntil: "domcontentloaded" }).catch(()=>{});
  console.log(B, "run", i, "login page", t1, "ms; sign-in->", new URL(page.url()).pathname, Date.now()-t2, "ms"); await ctx.close(); }
}
await b.close();
