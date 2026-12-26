/**
 * Gives every account that can still be opened with the published demo password a new random password and signs it out.
 * Accounts whose password was changed already are left alone, so a second run is harmless.
 *   npx tsx scripts/rotate-demo-passwords.ts                      shows which accounts would change, changes nothing
 *   npx tsx scripts/rotate-demo-passwords.ts --apply <new file>   changes them and writes the new passwords to that file
 * Keep the file outside the repository. Uses MIGRATE_DATABASE_URL / POSTGRES_URL_NON_POOLING / DATABASE_URL.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import postgres from "postgres";
import { DEMO_PASSWORD } from "../src/db/seed";
import { migrateDbUrl } from "../src/db/url";

async function main() {
  const apply = process.argv[2] === "--apply";
  const file = process.argv[3];
  if (process.argv[2] && !(apply && file)) throw new Error("Use: --apply <new file>");
  const url = migrateDbUrl();
  if (!url) throw new Error("Set MIGRATE_DATABASE_URL, POSTGRES_URL_NON_POOLING or DATABASE_URL");
  const sql = postgres(url, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  try {
    const all = await sql<{ id: string; role: string; phone: string; email: string | null; password_hash: string }[]>`
      select id, role, phone, email, password_hash from users order by role, phone`;
    const hit = all.filter((u) => bcrypt.compareSync(DEMO_PASSWORD, u.password_hash));
    console.log(`${all.length} accounts, ${hit.length} still open with the published password`);
    for (const u of hit) console.log(`  ${u.role} ${u.phone}`);
    if (!apply || !hit.length) return;
    const next = hit.map((u) => ({ ...u, password: randomBytes(12).toString("base64url") }));
    // Written first and never over an existing file, so that no password can be lost.
    writeFileSync(file, next.map((u) => `${u.role}\t${u.phone}\t${u.email ?? ""}\t${u.password}`).join("\n") + "\n", { flag: "wx" });
    await sql.begin(async (tx) => {
      for (const u of next)
        await tx`update users set password_hash = ${bcrypt.hashSync(u.password, 10)}, session_version = session_version + 1,
          failed_logins = 0, locked_until = null, updated_at = now() where id = ${u.id}`;
    });
    console.log(`Changed ${next.length} accounts and signed them out. New passwords: ${file}`);
  } finally {
    await sql.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
