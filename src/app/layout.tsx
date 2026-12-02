import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Plus_Jakarta_Sans } from "next/font/google";
import { LOCALE_COOKIE } from "@/lib/i18n";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";

// preload: false: student and parent screens use system fonts (src/lib/fonts.ts), so the web font is fetched only when a staff or sign-in page actually draws it.
const jakarta = Plus_Jakarta_Sans({ variable: "--font-jakarta", subsets: ["latin"], display: "swap", preload: false });

export const metadata: Metadata = {
  title: { default: "Gaurav Classes", template: "%s | Gaurav Classes" },
  description: "Multi-branch coaching centre management system",
  robots: { index: false, follow: false },
  applicationName: "Gaurav Classes",
  appleWebApp: { capable: true, title: "Gaurav Classes", statusBarStyle: "default" },
  icons: { icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0d1530" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  return (
    <html lang={saved === "hi" ? "hi" : "en"} className={jakarta.variable}>
      <body className="min-h-screen antialiased">
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
