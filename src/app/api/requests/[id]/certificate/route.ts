import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatDate, formatINR } from "@/lib/money";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";
import { makeScope } from "@/server/scope";
import { CERT_TYPES, getCertificate, type CertificateData } from "@/server/requests";

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function sentence(d: CertificateData): string {
  const who = `<strong>${esc(d.studentName)}</strong>${d.className ? `, class ${esc(d.className)},` : ""}`;
  const where = `<strong>Gaurav Classes, ${esc(d.branchName)}</strong>`;
  const batches = d.batches.length ? ` in ${d.batches.map((b) => `<strong>${esc(b)}</strong>`).join(", ")}` : "";
  if (d.type === "attendance" && d.attendance) {
    const a = d.attendance;
    return `This is to certify that ${who} is a student of ${where}${batches}, and has attended <strong>${a.attended}</strong> of <strong>${a.classes}</strong> recorded classes${a.percent === null ? "" : `, an attendance of <strong>${a.percent}%</strong>`}. Approved leave and medical leave count as attended.`;
  }
  if (d.type === "fee_paid" && d.fees) {
    const f = d.fees;
    return `This is to certify that ${who} is a student of ${where}${batches}. Fees due ${formatINR(f.totalPaise)}, received ${formatINR(f.paidPaise)}${f.balancePaise > 0 ? `, balance outstanding ${formatINR(f.balancePaise)}` : ", with no balance outstanding"}.`;
  }
  return `This is to certify that ${who} is a bonafide student of ${where}${batches}.`;
}

/**
 * The printable certificate of an approved request: a standalone page (no app shell, no script) so the browser's Print gives a clean sheet. Only the
 * person who asked and admins of that branch can open it, and only after approval; the content was frozen when it was approved.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.redirect(new URL("/login", req.url), 303);
  const { id } = await ctx.params;
  const cert = await getCertificate(await getDb(), { id: user.id, role: user.role, scope: makeScope(user) }, id);
  if (!cert) return new NextResponse("Not found", { status: 404 });
  const d = cert.data;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(CERT_TYPES[d.type])} ${cert.no}</title>
<style>
  body{font-family:Georgia,'Times New Roman',serif;color:#111;margin:0;background:#f3f4f6}
  .page{max-width:760px;margin:24px auto;background:#fff;padding:56px 64px;border:6px double #1f3a5f;box-sizing:border-box}
  h1{font-size:28px;margin:0;text-align:center;letter-spacing:.04em}
  .sub{text-align:center;color:#444;font-size:14px;margin-top:4px}
  h2{text-align:center;font-size:22px;margin:40px 0 28px;text-transform:uppercase;letter-spacing:.12em}
  p.body{font-size:18px;line-height:1.8;text-align:justify}
  .meta{display:flex;justify-content:space-between;margin-top:56px;font-size:14px}
  .sign{margin-top:72px;text-align:right;font-size:14px}
  .hint{max-width:760px;margin:12px auto;font:14px system-ui,sans-serif;color:#555;padding:0 16px}
  @media print{body{background:#fff}.page{margin:0;max-width:none}.hint{display:none}}
</style></head><body>
<p class="hint">Use your browser's Print (Ctrl+P) to print this page or save it as PDF.</p>
<div class="page" data-testid="certificate">
<h1>Gaurav Classes</h1>
<div class="sub">${esc(d.branchName)}${d.branchAddress ? `, ${esc(d.branchAddress)}` : ""}${d.branchPhone ? ` &middot; ${esc(d.branchPhone)}` : ""}</div>
<h2>${esc(CERT_TYPES[d.type])}</h2>
<p class="body">${sentence(d)}</p>
<div class="meta"><span>Certificate no. ${cert.no}</span><span>Date of issue: ${esc(formatDate(d.issuedOn))}</span></div>
<div class="sign">Issued by ${esc(cert.issuedBy || "the centre")}<br>for Gaurav Classes, ${esc(d.branchName)}</div>
</div></body></html>`;
  return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
}
