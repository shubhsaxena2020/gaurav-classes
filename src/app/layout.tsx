import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Figtree } from "next/font/google";
import { cookies } from "next/headers";
import { PwaRegister } from "@/components/pwa-register";
import { Toaster } from "@/components/ui/toast";
import { NavProgress } from "@/components/ui/nav-progress";
import { THEME_COOKIE } from "@/lib/theme";
import "./globals.css";

// Two self-hosted faces, one file each: Figtree (variable) for reading, Bricolage Grotesque (700 only) for headings and numbers.
const body = Figtree({ variable: "--font-body", subsets: ["latin"], display: "swap" });
const heading = Bricolage_Grotesque({ variable: "--font-heading", subsets: ["latin"], weight: ["700"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "Gaurav Classes", template: "%s | Gaurav Classes" },
  description: "Multi-branch coaching centre management system",
  robots: { index: false, follow: false },
  applicationName: "Gaurav Classes",
  appleWebApp: { capable: true, title: "Gaurav Classes", statusBarStyle: "default" },
  icons: { icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
};

// No maximumScale / userScalable: people must always be able to zoom.
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0b2e2a", colorScheme: "light dark" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const choice = (await cookies()).get(THEME_COOKIE)?.value;
  const theme = choice === "light" || choice === "dark" ? choice : undefined;
  return (
    <html lang="en" className={`${body.variable} ${heading.variable}`} data-theme={theme} suppressHydrationWarning>
      <body className="min-h-screen antialiased">
        <NavProgress />
        {children}
        <Toaster />
        <PwaRegister />
      </body>
    </html>
  );
}
