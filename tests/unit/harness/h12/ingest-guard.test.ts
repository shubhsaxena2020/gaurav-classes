/** WP-12 hostile files: every rejection happens from headers alone, quickly and without allocating the bomb. */
import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { INGEST_LIMITS, checkSize, detectUpload, inspectZip, readZipEntry } from "@/server/harness/ingest";
import { fakeXlsx, jpegHeader, makeDocx, makePptx, makeZip, pdf, pngHeader } from "../../../fixtures/harness/ingest/build";

const rej = (name: string, b: Uint8Array | string, re?: RegExp) => {
  const t0 = performance.now();
  const r = detectUpload(name, typeof b === "string" ? Buffer.from(b) : b);
  const ms = performance.now() - t0;
  expect(r.ok, `${name} should be rejected`).toBe(false);
  if (!r.ok && re) expect(r.reason).toMatch(re);
  expect(ms, `${name} rejection took ${ms}ms`).toBeLessThan(250);
  return r;
};

describe("size", () => {
  it("is checked from the declared length, before any buffering", () => {
    expect(checkSize(0)).toMatch(/empty/);
    expect(checkSize(INGEST_LIMITS.maxBytes + 1)).toMatch(/3 MB/);
    expect(checkSize(INGEST_LIMITS.maxBytes)).toBeNull();
    rej("big.csv", Buffer.alloc(INGEST_LIMITS.maxBytes + 1, 97), /3 MB/);
    rej("empty.csv", "", /empty/);
  });
});

describe("type and name", () => {
  it("accepts ordinary csv, text and a small image", () => {
    expect(detectUpload("marks.csv", Buffer.from("name,phone\nA,9\n"))).toMatchObject({ ok: true, kind: "csv" });
    expect(detectUpload("notes.txt", Buffer.from("hello"))).toMatchObject({ ok: true, kind: "text" });
    expect(detectUpload("scan.png", pngHeader(800, 600))).toMatchObject({ ok: true, kind: "image", width: 800 });
    expect(detectUpload("scan.jpg", jpegHeader(640, 480))).toMatchObject({ ok: true, kind: "image", height: 480 });
  });
  it("rejects unsupported kinds and extension/content mismatches", () => {
    for (const n of ["a.exe", "a.zip", "a.html", "a.svg", "a.js", "a.xlsm", "a.docm", "a.doc", "a.xls", "noext"]) rej(n, "x", /not supported/);
    rej("fake.csv", pngHeader(10, 10), /image/);
    rej("fake.png", "name,phone\nA,9", /not that kind|image/);
    rej("fake.xlsx", makeDocx(["hi"]), /different kind/);
    rej("fake.docx", "plain text", /not that kind/);
  });
  it("rejects programs, scripts, markup and binary blobs", () => {
    rej("a.txt", Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), /Programs/);
    rej("a.txt", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), /Programs/);
    rej("a.txt", "#!/bin/sh\nrm -rf /", /Programs/);
    rej("a.csv", "<html><script>alert(1)</script>", /Web pages/);
    rej("a.csv", '<?xml version="1.0"?><x/>', /Web pages/);
    rej("a.txt", Buffer.from([0x61, 0, 0x62, 0, 0x63, 0]), /text or CSV/);
  });
  it("rejects old and password-protected Office files (OLE) and legacy names", () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]);
    rej("a.xlsx", ole, /old-format or password-protected/);
    rej("a.docx", ole, /old-format or password-protected/);
  });
});

describe("pdf", () => {
  it("rejects encrypted PDFs and active content before anything reads them; a clean PDF is declined politely", () => {
    for (const bad of ["/Encrypt 5 0 R", "/OpenAction << /S /JavaScript /JS (app.alert(1)) >>", "/Names << /EmbeddedFile 3 0 R >>", "/AA << /O << /S /Launch >> >>"]) rej("a.pdf", pdf(bad), /encrypted or contains scripts/);
    rej("a.pdf", pdf("/Pages 2 0 R"), /not turned on/);
  });
});

describe("images", () => {
  it("rejects oversize pixel counts from the header alone", () => {
    rej("big.png", pngHeader(20_000, 20_000), /megapixels/);
    rej("wide.png", pngHeader(7000, 100), /megapixels/);
    rej("bomb.png", pngHeader(5000, 5000), /megapixels/); // 25 MP
    rej("big.jpg", jpegHeader(9000, 9000), /megapixels/);
    rej("zero.png", pngHeader(0, 10), /could not be read/);
  });
});

describe("archives", () => {
  it("rejects a decompression bomb by its declared sizes without inflating it", () => {
    const zeros = Buffer.alloc(30 * 1024 * 1024); // 30 MB of zeros compresses to ~30 KB
    const bomb = fakeXlsx([{ name: "xl/worksheets/sheet1.xml", data: zeros }]);
    expect(bomb.length).toBeLessThan(200_000);
    const before = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
    rej("bomb.xlsx", bomb, /expands to more|compressed far more/);
    const grew = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers - before;
    expect(grew).toBeLessThan(10 * 1024 * 1024);
  });
  it("rejects high-ratio entries below the size cap, too many entries, encryption, odd methods, traversal and zip64", () => {
    rej("r.xlsx", fakeXlsx([{ name: "xl/a.xml", data: Buffer.alloc(8 * 1024 * 1024) }]), /compressed far more/);
    rej("many.xlsx", fakeXlsx(Array.from({ length: 450 }, (_, i) => ({ name: `xl/p${i}.xml`, data: "<a/>" }))), /parts/);
    rej("enc.xlsx", fakeXlsx([{ name: "xl/a.xml", data: "<a/>", flags: 1 }]), /password-protected/);
    rej("trav.xlsx", fakeXlsx([{ name: "../../evil.xml", data: "<a/>" }]), /unsafe path/);
    rej("abs.xlsx", fakeXlsx([{ name: "/etc/passwd", data: "x" }]), /unsafe path/);
    rej("win.xlsx", fakeXlsx([{ name: "C:evil.xml", data: "x" }]), /unsafe path/);
    const lie = fakeXlsx([{ name: "xl/a.xml", data: "<a/>", declaredSize: 0xffffffff }]);
    rej("z64.xlsx", lie, /very large/);
    const lieBig = inspectZip(fakeXlsx([{ name: "xl/a.xml", data: "<a/>", declaredSize: 25 * 1024 * 1024 }]));
    expect(lieBig.ok).toBe(false);
    expect(inspectZip(Buffer.from("PK\x03\x04 not really")).ok).toBe(false);
  });
  it("a part that lies about its size cannot inflate past the declared length", () => {
    const real = Buffer.alloc(200_000, 1);
    const z = makeZip([{ name: "xl/workbook.xml", data: "<w/>" }, { name: "x.xml", data: real, declaredSize: 1000, declaredComp: deflateRawSync(real).length }]);
    const i = inspectZip(z);
    expect(i.ok).toBe(true);
    if (i.ok) expect(() => readZipEntry(z, i.entries.find((e) => e.name === "x.xml")!)).toThrow();
  });
  it("rejects macros, embedded objects, external relationships and XML entities in Office files", () => {
    rej("m.xlsx", fakeXlsx([{ name: "xl/vbaProject.bin", data: "x" }]), /macros or embedded/);
    rej("m2.xlsx", fakeXlsx([], '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>'), /macros/);
    rej("o.docx", makeDocx(["hi"], [{ name: "word/embeddings/oleObject1.bin", data: "x" }]), /macros or embedded/);
    rej("a.docx", makeDocx(["hi"], [{ name: "word/activeX/activeX1.xml", data: "<a/>" }]), /macros or embedded/);
    rej("t.docx", makeDocx(["hi"], [{ name: "word/_rels/document.xml.rels", data: '<Relationships><Relationship Id="r" Type="http://x/attachedTemplate" Target="http://evil/t.dotm" TargetMode="External"/></Relationships>' }]), /external resource/);
    rej("x.docx", makeDocx(["hi"], [{ name: "word/settings.xml", data: '<!DOCTYPE s [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><s>&b;</s>' }]), /XML features/);
    rej("p.pptx", makePptx([["a"]], [{ name: "ppt/media/x.html", data: "<a/>" }]), /macros or embedded/);
  });
  it("a plain docx and pptx pass; an external hyperlink alone is allowed", () => {
    expect(detectUpload("a.docx", makeDocx(["hello"]))).toMatchObject({ ok: true, kind: "docx" });
    expect(detectUpload("a.docx", makeDocx(["hello"], [{ name: "word/_rels/document.xml.rels", data: '<Relationships><Relationship Id="r" Type="http://x/hyperlink" Target="https://example.org" TargetMode="External"/></Relationships>' }]))).toMatchObject({ ok: true });
    expect(detectUpload("a.pptx", makePptx([["x"]]))).toMatchObject({ ok: true, kind: "pptx" });
  });
});
