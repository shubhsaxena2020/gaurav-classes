import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** A NUL byte cannot be stored in Postgres text; strip it from anything that reaches a query (search boxes, URL parameters). */
export const noNul = (s: string) => s.split(String.fromCharCode(0)).join("");
