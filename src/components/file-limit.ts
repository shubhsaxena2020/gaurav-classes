import type { ChangeEvent } from "react";

/** onChange for a file input: a file over the limit makes the field invalid, so the browser stops the submit and says why (instead of uploading megabytes to be refused). */
export function fileLimit(maxBytes: number, message: string) {
  return (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.setCustomValidity(f && f.size > maxBytes ? message : "");
  };
}
