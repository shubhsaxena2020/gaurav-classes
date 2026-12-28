import { z } from "zod";

// Some gateways populate every optional argument. Normalize only at optional fields,
// never inside filters, marks, required payment amounts or a person's free text.
export function unused<T extends z.ZodType>(field:T) {
  return z.preprocess(v => v === "" || v === null || v === 0 || (Array.isArray(v) && !v.length)
    ? undefined : v, field.optional()).optional();
}

export function choice<const T extends readonly string[]>(values:T) {
  return z.preprocess(v => v === "auto" || v === "" || v === null ? undefined : v,
    z.enum(values).optional()).optional().meta({enum:["auto",...values]});
}
