/**
 * Minimal, defensive ZIP reader for Office files (WP-12). It reads the central directory only (no parsing of file bodies) and rejects before any
 * inflate: encryption, zip64, odd methods, too many entries, huge declared sizes, high expansion ratios, traversal names. Bodies are inflated one
 * at a time with a hard output cap, and the inflated length must equal the declared length. Pure, synchronous, no I/O.
 */
import { inflateRawSync } from "node:zlib";
import { INGEST_LIMITS } from "./limits";

export type ZipEntry = { name: string; method: 0 | 8; compSize: number; size: number; offset: number };
export type ZipInspect = { ok: true; entries: ZipEntry[] } | { ok: false; reason: string };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export function inspectZip(bytes: Uint8Array): ZipInspect {
  const L = INGEST_LIMITS.zip;
  if (bytes.length < 22) return { ok: false, reason: "The file is not a valid archive." };
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { ok: false, reason: "The file is not a valid archive." };
  const disk = u16(bytes, eocd + 4);
  const total = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdOff = u32(bytes, eocd + 16);
  if (disk !== 0 || total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return { ok: false, reason: "Multi-part or very large archives are not accepted." };
  if (total > L.maxEntries) return { ok: false, reason: `The file holds ${total} parts; at most ${L.maxEntries} are accepted.` };
  if (cdOff + cdSize > eocd) return { ok: false, reason: "The file is not a valid archive." };
  const entries: ZipEntry[] = [];
  let p = cdOff;
  let sum = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) return { ok: false, reason: "The file is not a valid archive." };
    const flags = u16(bytes, p + 8);
    const method = u16(bytes, p + 10);
    const compSize = u32(bytes, p + 20);
    const size = u32(bytes, p + 24);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const offset = u32(bytes, p + 42);
    if (nameLen === 0 || nameLen > L.maxNameLen || p + 46 + nameLen > bytes.length) return { ok: false, reason: "The file holds a part with an invalid name." };
    const name = Buffer.from(bytes.subarray(p + 46, p + 46 + nameLen)).toString("utf8");
    if (flags & 0x1) return { ok: false, reason: "The file is password-protected." };
    if (method !== 0 && method !== 8) return { ok: false, reason: "The file uses an unsupported compression method." };
    if (/(^|\/)\.\.(\/|$)|^\/|\\|\0|^[A-Za-z]:/.test(name)) return { ok: false, reason: "The file holds a part with an unsafe path." };
    if (compSize === 0xffffffff || size === 0xffffffff) return { ok: false, reason: "Multi-part or very large archives are not accepted." };
    if (size > L.maxEntryBytes) return { ok: false, reason: "The file expands to more than the allowed size." };
    if (size > L.ratioFloorBytes && size / Math.max(compSize, 1) > L.maxRatio) return { ok: false, reason: "The file is compressed far more than a normal document (possible decompression bomb)." };
    if (offset + 30 > cdOff) return { ok: false, reason: "The file is not a valid archive." };
    sum += size;
    if (sum > L.maxTotalBytes) return { ok: false, reason: "The file expands to more than the allowed size." };
    if (!name.endsWith("/")) entries.push({ name, method: method as 0 | 8, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { ok: true, entries };
}

/** Inflate one entry. Throws a plain Error (never the raw zlib one) on any inconsistency. `maxBytes` caps the output before it is allocated. */
export function readZipEntry(bytes: Uint8Array, e: ZipEntry, maxBytes = INGEST_LIMITS.zip.maxEntryBytes): Uint8Array {
  if (e.size > maxBytes) throw new Error("part too large");
  if (u32(bytes, e.offset) !== 0x04034b50) throw new Error("bad local header");
  const start = e.offset + 30 + u16(bytes, e.offset + 26) + u16(bytes, e.offset + 28);
  const raw = bytes.subarray(start, start + e.compSize);
  if (raw.length !== e.compSize) throw new Error("truncated part");
  if (e.method === 0) {
    if (raw.length !== e.size) throw new Error("size mismatch");
    return raw;
  }
  let out: Buffer;
  try {
    out = inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) });
  } catch {
    throw new Error("corrupt part");
  }
  if (out.length !== e.size) throw new Error("size mismatch");
  return out;
}
