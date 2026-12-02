import type { AppProps } from "next/app";
import { PHONE_FONT } from "@/lib/fonts";
import "../app/globals.css";

/**
 * Wrapper for the few Pages Router screens (currently only /home). Those pages are server-rendered with NO client
 * JavaScript and no web font; see src/pages/home.tsx. The app proper lives in src/app.
 */
export default function App({ Component, pageProps }: AppProps) {
  return (
    <div style={{ fontFamily: PHONE_FONT }}>
      <Component {...pageProps} />
    </div>
  );
}
