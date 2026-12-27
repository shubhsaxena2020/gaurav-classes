"use client";

/** Last resort when even the root layout fails. Plain markup: no app styles or components are assumed to be loadable. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", background: "#fff3d6", color: "#063e32", boxSizing: "border-box", minHeight: "100vh", placeItems: "center", margin: 0, padding: 24 }}>
        <div style={{ maxWidth: 420, textAlign: "center" }} role="alert">
          <h1 style={{ fontSize: "clamp(34px, 6vw, 60px)", lineHeight: 1, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ fontSize: 17 }}>Please try again. If it keeps happening, tell the centre.</p>
          {error.digest && <p style={{ color: "#36564c", fontSize: 12 }}>Reference: {error.digest}</p>}
          <button type="button" onClick={reset} style={{ marginTop: 16, padding: "15px 30px", border: 0, borderRadius: 50, fontSize: 17, fontWeight: 700, background: "#ffce30", color: "#063e32", cursor: "pointer" }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
