import { Bricolage_Grotesque, Figtree } from "next/font/google";

// Two self-hosted faces, one file each: Figtree (variable) for reading, Bricolage Grotesque (700 only) for headings and numbers.
// Shared by the App Router layout and the Pages Router wrapper (/home) so both draw the same type.
const body = Figtree({ variable: "--font-body", subsets: ["latin"], display: "swap" });
const heading = Bricolage_Grotesque({ variable: "--font-heading", subsets: ["latin"], weight: ["700"], display: "swap" });
export const fontClass = `${body.variable} ${heading.variable}`;
