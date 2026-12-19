import { z } from "zod";
import raw from "../harness-config.json";
import { MODEL_TIERS } from "./ids";

const Tier = z.enum(MODEL_TIERS);
const Model = z.object({ envVar: z.string().min(1), default: z.string().min(1) });

/** Versioned policy table (plan 2.3) so evals can compare routing policies. Validated once at import. */
export const HarnessConfigSchema = z.object({
  version: z.number().int().min(1),
  models: z.object({ flash: Model, pro: Model }),
  routing: z.record(z.string(), Tier),
  limits: z.object({
    maxToolsPerCall: z.number().int().min(1).max(64),
    reactiveMaxSteps: z.number().int().min(1).max(20),
    parallelToolCalls: z.number().int().min(1).max(8),
    maxReplans: z.number().int().min(0).max(5),
    modelRetries: z.number().int().min(0).max(3),
    toolRetries: z.number().int().min(0).max(3),
    maxProCallsPerStep: z.number().int().min(0).max(3),
    schemaRepairTurns: z.number().int().min(0).max(3),
  }),
  sampling: z.object({ toolTurnTemperature: z.number().min(0).max(2), draftTemperature: z.number().min(0).max(2), minMaxTokens: z.number().int().min(1000), stream: z.boolean() }),
});
export type HarnessConfig = z.infer<typeof HarnessConfigSchema>;

export const harnessConfig: HarnessConfig = HarnessConfigSchema.parse(raw);
export type RouteTask = keyof typeof raw.routing;
