/** Refuses any Postgres target that is not an explicitly disposable local test database (H5-08). */
export function assertDisposableTarget(raw: string | undefined): URL {
  if (!raw) throw new Error("no database URL");
  const u = new URL(raw);
  const host = u.hostname;
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") throw new Error(`refusing non-loopback database host: ${host}`);
  const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!/^gc_h05_[a-z0-9_]+$/.test(name)) throw new Error(`refusing database "${name}": a disposable test database must be named gc_h05_<something>`);
  return u;
}
