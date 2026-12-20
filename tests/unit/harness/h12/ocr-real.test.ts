/**
 * WP-12 acceptance: OCR on 10 sample scans reaches >= 90 percent word accuracy on clean print. Runs the REAL tesseract.js engine, so it needs the
 * English language data on disk: set TESSDATA_PATH to a folder containing eng.traineddata (uncompressed). Skipped otherwise (no network in tests).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractUpload, tesseractEngine, wordAccuracy } from "@/server/harness/ingest";

const lang = process.env.TESSDATA_PATH;
const dir = join(process.cwd(), "tests", "fixtures", "harness", "ingest", "scans");

describe.skipIf(!lang || !existsSync(join(lang, "eng.traineddata")))("OCR on sample scans (real engine)", () => {
  it("averages at least 90 percent word accuracy over 10 clean scans, each flagged for review", async () => {
    const engine = tesseractEngine({ langPath: lang });
    const scores: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const bytes = readFileSync(join(dir, `scan${i}.png`));
      const r = await extractUpload(`scan${i}.png`, bytes, { ocr: engine });
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.doc.warnings[0]).toMatch(/check every line/);
      scores.push(wordAccuracy(readFileSync(join(dir, `scan${i}.txt`), "utf8"), r.doc.text.replace(/\n/g, " ")));
    }
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    console.log("OCR word accuracy per scan:", scores.map((s) => s.toFixed(3)).join(" "), "mean", mean.toFixed(3));
    expect(scores).toHaveLength(10);
    expect(mean).toBeGreaterThanOrEqual(0.9);
  }, 240_000);
});
