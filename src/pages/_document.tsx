import Document, { Head, Html, Main, NextScript, type DocumentContext, type DocumentInitialProps } from "next/document";

type Props = DocumentInitialProps & { lang: string };

/** Sets <html lang> from the saved language and links the web app manifest and icons (the App Router layout does this for src/app). */
export default class AppDocument extends Document<Props> {
  static async getInitialProps(ctx: DocumentContext): Promise<Props> {
    const initial = await Document.getInitialProps(ctx);
    const m = /(?:^|;\s*)gc_lang=(hi|en)/.exec(ctx.req?.headers.cookie ?? "");
    return { ...initial, lang: m?.[1] ?? "en" };
  }

  render() {
    return (
      <Html lang={this.props.lang}>
        <Head>
          <meta name="theme-color" content="#0d1530" />
          <meta name="application-name" content="Gaurav Classes" />
          <meta name="robots" content="noindex,nofollow" />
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
