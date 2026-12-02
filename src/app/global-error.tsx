"use client";

/** Last resort when even the root layout fails. Plain markup: no app styles or components are assumed to be loadable. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", minHeight: "100vh", placeItems: "center", margin: 0, padding: 24 }}>
        <div style={{ maxWidth: 420, textAlign: "center" }} role="alert">
          <h1 style={{ fontSize: 24, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ color: "#555", fontSize: 14 }}>Please try again. If it keeps happening, tell the centre.</p>
          {error.digest && <p style={{ color: "#777", fontSize: 12 }}>Reference: {error.digest}</p>}
          <button type="button" onClick={reset} style={{ marginTop: 16, padding: "10px 18px", fontSize: 16 }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
