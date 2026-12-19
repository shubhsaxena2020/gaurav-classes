/**
 * Test-database safety for the perf test (H5-08, H5N-03, H5N-04). Three independent layers:
 *  1. `safeConnection` turns the configured URL into plain connection fields. A loopback host, an explicit port, a `gc_h05_*` database name and
 *     NOTHING else: a query string (which the driver would honour, e.g. `?host=...`) or fragment is refused, and the driver is later given the
 *     fields, never the URL, so no hidden override can redirect the connection.
 *  2. `assertOnlyDisposableDatabases`: the server's database list must contain only the defaults and `gc_h05_*` databases (an independent
 *     "this cluster is disposable" marker, checked over the real connection).
 *  3. `ScratchDb` creates ONE database with a random name and may drop only that name, and only if its own CREATE succeeded.
 */
import { randomBytes } from "node:crypto";

export type SafeConnection = { host: string; port: number; user: string; password: string; database: string };
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DISPOSABLE_NAME = /^gc_h05_[a-z0-9_]+$/;

export function safeConnection(raw: string | undefined): SafeConnection {
  if (!raw) throw new Error("no database URL");
  const u = new URL(raw);
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error(`refusing protocol ${u.protocol}`);
  if (!LOOPBACK.has(u.hostname)) throw new Error(`refusing non-loopback database host: ${u.hostname}`);
  if (u.search || u.hash) throw new Error("refusing a connection URL with a query string or fragment (the driver could be redirected by it)");
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("refusing a connection URL without an explicit port");
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!DISPOSABLE_NAME.test(database)) throw new Error(`refusing database "${database}": a disposable test database must be named gc_h05_<something>`);
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database };
}
/** Kept for callers that only need the check. */
export const assertDisposableTarget = (raw: string | undefined): SafeConnection => safeConnection(raw);

/** The cluster must hold nothing but Postgres' own databases and gc_h05_* test databases. */
export function assertOnlyDisposableDatabases(names: string[]): void {
  const foreign = names.filter((n) => !["postgres", "template0", "template1"].includes(n) && !DISPOSABLE_NAME.test(n));
  if (foreign.length) throw new Error(`refusing: this server also holds non-test databases (${foreign.length}); it is not a disposable cluster`);
}

/** One scratch database, created and dropped by this run only. `drop` does nothing unless this instance's own CREATE succeeded. */
export class ScratchDb {
  readonly name = `gc_h05_perf_${randomBytes(8).toString("hex")}`;
  created = false;
  constructor(public exec: (statement: string) => Promise<unknown>) {
    if (!DISPOSABLE_NAME.test(this.name)) throw new Error("bad scratch name");
  }
  async create(): Promise<void> {
    await this.exec(`create database ${this.name}`); // fails if the name exists, leaving created = false
    this.created = true;
  }
  async drop(): Promise<void> {
    if (!this.created) return;
    await this.exec(`drop database ${this.name}`);
    this.created = false;
  }
}

/**
 * Positive, independently provisioned proof that the server is a throwaway one (H5-08, H5N-03). Names alone prove nothing: whoever starts the
 * disposable container also creates, in the connected database, `h05_disposable_marker(token text)` holding a random token, and passes the same
 * token to the test in H05_PG_PROOF. A server that merely has a matching database name has no marker and is refused before any DDL.
 */
export function assertDisposableProof(token: string | undefined, marker: string | undefined): void {
  if (!token || token.length < 16) throw new Error("refusing: H05_PG_PROOF must be a provisioning token of at least 16 characters");
  if (marker === undefined) throw new Error("refusing: the server has no h05_disposable_marker, so it was not provisioned as a disposable test cluster");
  if (marker !== token) throw new Error("refusing: the server's disposable marker does not match H05_PG_PROOF");
}
export const PROOF_SQL = "select token from h05_disposable_marker limit 1";
