/**
 * The gate every upload passes BEFORE any parser sees it (WP-12): size, real type from magic bytes (the extension must agree), and the
 * hostile-file rules from the plan: no encryption, macros, embedded objects, external relationships, XML entities/doctypes, PDF actions,
 * legacy OLE Office files, executables, scripts or HTML/SVG. Rejections are plain English and cost only a header scan.
 */
import { INGEST_LIMITS, type UploadKind } from "./limits";
import { inspectZip, readZipEntry, type ZipEntry } from "./zip";

export type Detected = { ok: true; kind: UploadKind; zip?: ZipEntry[]; width?: number; height?: number } | { ok: false; reason: string };
const no = (reason: string): Detected => ({ ok: false, reason });

const ext = (name: string) => (/\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1] ?? "").toLowerCase();
const EXT_KIND: Record<string, UploadKind> = { csv: "csv", tsv: "csv", txt: "text", xlsx: "xlsx", docx: "docx", pptx: "pptx", png: "image", jpg: "image", jpeg: "image" };
const starts = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/** Size is checked from the declared length BEFORE the body is buffered; call it again on the real length. */
export function checkSize(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return "The file is empty.";
  if (n > INGEST_LIMITS.maxBytes) return `The file is ${(n / 1024 / 1024).toFixed(1)} MB. The limit is ${INGEST_LIMITS.maxBytes / 1024 / 1024} MB; split it or save a smaller copy.`;
  return null;
}

const PDF_BAD = /\/(Encrypt|JavaScript|JS|Launch|OpenAction|AA|EmbeddedFile|RichMedia|XFA|SubmitForm|ImportData)\b/;

function imageSize(b: Uint8Array): { width: number; height: number } | null {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return b.length >= 24 ? { width: ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0, height: ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0 } : null;
  if (starts(b, [0xff, 0xd8, 0xff])) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) {
        i += 1;
        continue;
      }
      const len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

/** Look at the bytes and the name; decide whether the file may be read at all, and as what. */
export function detectUpload(name: string, bytes: Uint8Array): Detected {
  const sz = checkSize(bytes.length);
  if (sz) return no(sz);
  const claimed = EXT_KIND[ext(name)];
  if (!claimed && ext(name) !== "pdf") return no("This file type is not supported. Upload a CSV, Excel (.xlsx), Word (.docx), PowerPoint (.pptx), text file, or a PNG/JPEG photo.");

  // ---- containers and binaries first (content decides, the extension only has to agree)
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04]) || starts(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    const z = inspectZip(bytes);
    if (!z.ok) return no(z.reason);
    const names = z.entries.map((e) => e.name);
    const has = (n: string) => names.includes(n);
    const kind: UploadKind | null = has("xl/workbook.xml") ? "xlsx" : has("word/document.xml") ? "docx" : has("ppt/presentation.xml") ? "pptx" : null;
    if (!kind) return no("This archive is not an Excel, Word or PowerPoint file.");
    if (names.some((n) => /vbaProject\.bin$|vbaData\.xml$|\/embeddings\/|\/activeX\/|\.(exe|dll|js|vbs|bat|cmd|ps1|zip|jar|7z|rar|gz|html?|svg)$/i.test(n))) return no("The file contains macros or embedded objects, which are not accepted. Save a plain copy without them.");
    const types = z.entries.find((e) => e.name === "[Content_Types].xml");
    if (types) {
      try {
        const t = Buffer.from(readZipEntry(bytes, types, 1_000_000)).toString("utf8");
        if (/macroEnabled/i.test(t)) return no("The file contains macros, which are not accepted. Save it as a plain .xlsx/.docx/.pptx.");
      } catch {
        return no("The file is not a valid Office document.");
      }
    }
    // Every XML part: no DOCTYPE or ENTITY (expansion attacks, external entities), no external relationship other than a plain hyperlink.
    let scanned = 0;
    for (const e of z.entries) {
      if (!/\.(xml|rels)$/i.test(e.name) || e.size > 8 * 1024 * 1024) continue;
      scanned += e.size;
      if (scanned > INGEST_LIMITS.zip.xmlScanBytes * 4) return no("The file holds too much XML to check safely.");
      let xml: string;
      try {
        xml = Buffer.from(readZipEntry(bytes, e)).toString("utf8");
      } catch {
        return no("The file is not a valid Office document.");
      }
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return no("The file contains XML features that are not accepted.");
      if (e.name.endsWith(".rels")) {
        for (const m of xml.matchAll(/<Relationship\b[^>]*>/gi)) {
          if (/TargetMode\s*=\s*"External"/i.test(m[0]) && !/Type\s*=\s*"[^"]*\/hyperlink"/i.test(m[0])) return no("The file links to an external resource, which is not accepted.");
        }
      }
    }
    if (claimed !== kind) return no(`The file name says ${ext(name)} but the content is a different kind of file.`);
    return { ok: true, kind, zip: z.entries };
  }
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return no("This is an old-format or password-protected Office file. Save it as a new .xlsx/.docx/.pptx without a password and try again.");
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 1_500_000))).toString("latin1");
    if (PDF_BAD.test(head) || PDF_BAD.test(Buffer.from(bytes.subarray(Math.max(0, bytes.length - 100_000))).toString("latin1"))) return no("This PDF is encrypted or contains scripts or embedded files, which are not accepted.");
    return no("PDF reading is not turned on yet. Export the table as CSV, or upload a photo or scan of the page as PNG/JPEG.");
  }
  if (starts(bytes, [0x4d, 0x5a]) || starts(bytes, [0x7f, 0x45, 0x4c, 0x46]) || starts(bytes, [0x23, 0x21]) || starts(bytes, [0xca, 0xfe, 0xba, 0xbe])) return no("Programs and scripts are not accepted.");

  // ---- images
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47]) || starts(bytes, [0xff, 0xd8, 0xff])) {
    if (claimed !== "image") return no(`The file name says ${ext(name)} but the content is an image.`);
    const d = imageSize(bytes);
    if (!d || !d.width || !d.height) return no("The image could not be read.");
    const L = INGEST_LIMITS.image;
    if (d.width > L.maxSide || d.height > L.maxSide || d.width * d.height > L.maxPixels) return no(`The image is ${d.width}x${d.height}. The limit is ${L.maxPixels / 1_000_000} megapixels; save a smaller copy.`);
    return { ok: true, kind: "image", width: d.width, height: d.height };
  }

  if (!claimed) return no("This file is not a PDF.");
  // ---- text: no NULs, no markup, no BOM-less UTF-16
  if (claimed === "xlsx" || claimed === "docx" || claimed === "pptx" || claimed === "image") return no(`The file name says ${ext(name)} but the content is not that kind of file.`);
  const head = bytes.subarray(0, Math.min(bytes.length, 8192));
  if (head.includes(0)) return no("This does not look like a text or CSV file.");
  const sniff = Buffer.from(head).toString("latin1").trimStart().slice(0, 400).toLowerCase();
  if (/^(<!doctype|<html|<svg|<\?xml|<\?php|<script|%!ps)/.test(sniff)) return no("Web pages, SVG, XML and scripts are not accepted. Upload CSV, Excel, Word, PowerPoint, text or a photo.");
  return { ok: true, kind: claimed };
}
