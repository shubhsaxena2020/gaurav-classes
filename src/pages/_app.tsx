import type { AppProps } from "next/app";
import { fontClass } from "@/lib/fonts";
import "../app/globals.css";
import "../app/(app)/signed-in.css";

/** Shared fonts and styles for the server-rendered family home. */
export default function App({ Component, pageProps }: AppProps) {
  return (
    <div className={fontClass}>
      <Component {...pageProps} />
    </div>
  );
}
