import Document, { Head, Html, Main, NextScript, type DocumentContext, type DocumentInitialProps } from "next/document";
import { THEME_COOKIE } from "@/lib/theme";

/** Links the web app manifest and icons (the App Router layout does this for src/app) and applies the remembered light/dark choice on the server. */
export default class AppDocument extends Document<{ theme?: string }> {
  static async getInitialProps(ctx: DocumentContext): Promise<DocumentInitialProps & { theme?: string }> {
    const initial = await Document.getInitialProps(ctx);
    const m = new RegExp(`(?:^|;\s*)${THEME_COOKIE}=(light|dark)`).exec(ctx.req?.headers.cookie ?? "");
    return { ...initial, theme: m?.[1] };
  }
  render() {
    return (
      <Html lang="en" data-theme={this.props.theme}>
        <Head>
          <meta name="theme-color" content="#0b2e2a" />
          <meta name="application-name" content="Gaurav Classes" />
          <meta name="robots" content="noindex,nofollow" />
          <meta name="color-scheme" content="light dark" />
          <link rel="manifest" href="/manifest.webmanifest" />
          <link rel="icon" href="/icons/icon-192.png" sizes="192x192" type="image/png" />
          <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        </Head>
        <body className="min-h-screen antialiased">
          <Main />
          <NextScript />
        </body>
      </Html>
    );
  }
}
