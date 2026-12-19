/** WP-04 feature flag. OFF unless the environment says "1". Plan v2 defers research to Stage 3; the code ships dark. */
export const RESEARCH_FLAG = "HARNESS_RESEARCH_ENABLED";
export const researchEnabled = (env: Record<string, string | undefined> = process.env): boolean => env[RESEARCH_FLAG] === "1";
