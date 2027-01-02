// The model's own account of what it checked or corrected. Where work was made in the turn, the code reports the checks
// that really ran, so these sentences are taken out of the reply. Only the model's text is read here.
import { sentencesOf } from "./answer";

const did = /\bI(?:['’]ve| have)?(?: (?:also|then|now|already|carefully|personally|since))* (?:re-?checked|checked|double[- ]checked|cross[- ]checked|verified|re-?solved|solved|corrected|fixed|reviewed|changed|validated)\b|\b(?:all|every|each)\b[^\n]*\b(?:verified|checked|confirmed|validated)\b|\bno (?:corrections?|changes?|errors?|mistakes?)\b|\b(?:\d+|one|two|three|four|five) (?:corrections?|errors?|mistakes?)\b|\b(?:was|were|has been|have been) (?:re-?)?(?:checked|verified|corrected|fixed)\b|^\W*(?:corrected|checked|verified|fixed)\b/i;
const about = /\b(?:answers?|keys?|questions?|solutions?|sums?|options?|calculations?|corrections?|errors?|mistakes?|paper)\b/i;

export function withoutCheckClaims(reply: string) {
  const kept = sentencesOf(reply).filter(s => !(did.test(s.trim()) && about.test(s)));
  return kept.join("").replace(/\n{3,}/g, "\n\n").trim();
}

/** Drops the model's lines that only point at a file: its card already names it and holds the button. */
export function withoutCardEcho(reply: string, files: { title: string; name: string }[]) {
  const plain = (s: string) => s.toLowerCase().replace(/[*_`"“”]/g, "");
  const names = files.flatMap(f => [f.name, f.name.replace(/\.\w+$/, ""), f.title.split(" · ")[0]]).map(plain).sort((a, b) => b.length - a.length);
  const points = (line: string) => {
    const named = names.find(n => plain(line).includes(n));
    return !!named && (plain(line).replace(named, "").match(/[\p{L}\p{N}]+/gu)?.length ?? 0) <= 4;
  };
  return reply.split("\n").filter(line => !points(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
