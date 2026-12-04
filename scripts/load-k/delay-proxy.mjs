// LOCAL-ONLY TCP proxy that adds a fixed delay to every chunk in each direction, so a laptop-local Postgres behaves like one a few milliseconds away
// (Vercel bom1 to the Supabase pooler in Mumbai is a few ms per round trip; locally it is about 0.1 ms).
//   node scripts/load-k/delay-proxy.mjs <listen-port> <target-port> <one-way-ms>      e.g.  55451 55450 1.5   (about 3 ms round trip)
// Windows timers tick at about 15 ms, so setTimeout cannot delay by 1 to 2 ms; this polls with setImmediate while anything is waiting (idle: no CPU).
import net from "node:net";
const [lp, tp, ms] = process.argv.slice(2).map(Number);
if (!lp || !tp || Number.isNaN(ms)) throw new Error("usage: delay-proxy.mjs <listen-port> <target-port> <one-way-ms>");
const delayNs = BigInt(Math.round(ms * 1e6));
const q = [];
let pumping = false;
function pump() {
  const now = process.hrtime.bigint();
  while (q.length && q[0].due <= now) { const it = q.shift(); if (it.to.writable) it.to.write(it.chunk); }
  if (q.length) setImmediate(pump); else pumping = false;
}
const delayed = (to) => (chunk) => {
  q.push({ due: process.hrtime.bigint() + delayNs, to, chunk });
  if (!pumping) { pumping = true; setImmediate(pump); }
};
net.createServer((c) => {
  const s = net.connect(tp, "127.0.0.1");
  c.setNoDelay(true); s.setNoDelay(true);
  c.on("data", delayed(s));
  s.on("data", delayed(c));
  const end = () => { c.destroy(); s.destroy(); };
  c.on("error", end); s.on("error", end); c.on("close", end); s.on("close", end);
}).listen(lp, "127.0.0.1", () => console.log(`delay proxy 127.0.0.1:${lp} -> 127.0.0.1:${tp}, +${ms} ms each way`));
