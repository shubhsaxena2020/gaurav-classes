/**
 * What a file really is, from its first bytes. The name and the browser-declared type are never trusted:
 * a renamed .exe (starts with "MZ") is not any of the allowed kinds.
 */
export type NoteFileType = "pdf" | "png" | "jpg";

export const NOTE_MIME: Record<NoteFileType, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg" };
export const NOTE_EXT: Record<NoteFileType, string[]> = { pdf: ["pdf"], png: ["png"], jpg: ["jpg", "jpeg"] };

export function sniffNoteFile(b: Buffer): NoteFileType | null {
  if (b.length > 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  return null;
}
