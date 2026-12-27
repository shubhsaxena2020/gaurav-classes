import type { AppProps } from "next/app";
import { fontClass } from "@/lib/fonts";
import "../app/globals.css";
import "../app/(app)/signed-in.css";

/**
 * Wrapper for the few Pages Router screens (currently only /home). Those pages are server-rendered with NO client
 * JavaScript; see src/pages/home.tsx. The app proper lives in src/app.
 */
export default function App({ Component, pageProps }: AppProps) {
  return (
    <div className={fontClass}>
      <Component {...pageProps} />
    </div>
  );
}
