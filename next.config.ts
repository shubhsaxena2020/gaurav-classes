import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-src 'self' https://www.youtube-nocookie.com",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Tailwind CSS v4 is compiled by the Turbopack loader (there is no PostCSS config).
  turbopack: {
    rules: {
      "*.css": {
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Keep the font loader and its Unicode tables on native file URLs.
  serverExternalPackages: ["@electric-sql/pglite", "pdfkit", "unicode-properties"],
  // The in-memory demo database (wasm + data, ~25 MB) is only bundled outside Vercel production; a real deployment has a real database,
  // and a smaller function starts faster. DEMO_FALLBACK=1 at build time keeps it.
  outputFileTracingIncludes: {
    "/api/assistant/turn": ["./src/server/ai/agent/harness/*.py"],
    "/assistant": ["./src/server/ai/agent/harness/*.py"],
    ...(process.env.VERCEL_ENV === "production" && process.env.DEMO_FALLBACK !== "1" ? {} : { "/**": ["./node_modules/@electric-sql/pglite/dist/**/*"] }),
  },
  experimental: { useTypeScriptCli: false, serverActions: { bodySizeLimit: "4mb" } },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // The worker file must always be re-checked so a new version reaches phones quickly.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
