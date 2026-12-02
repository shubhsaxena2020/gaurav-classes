import Document, { Head, Html, Main, NextScript } from "next/document";

/** Links the web app manifest and icons (the App Router layout does this for src/app). */
export default class AppDocument extends Document {
  render() {
    return (
      <Html lang="en">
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
