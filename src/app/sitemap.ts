import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { exams } from "@/components/intro/centre";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const request = await headers();
  const origin = `${request.get("x-forwarded-proto") === "http" ? "http" : "https"}://${request.get("host")}`;
  return [
    "/", "/exams", "/batches-and-timetable", "/study-material", "/results", "/gaurav-sir",
    "/student-app", "/faq", "/contact", ...exams.map(name => `/courses/${name.toLowerCase()}`),
  ].map(path => ({ url: new URL(path, origin).href }));
}
