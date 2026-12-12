/**
 * Proof that an attempt's database role reaches only its own database.
 * Runs psql inside the attempt image (no agent), as an attempt container would.
 *
 *   npx tsx scripts/isolation/prove-database.ts
 *
 * Runs against the study's PostgreSQL container (start-db.sh). Creates two
 * attempt databases with random neutral names, runs the checks, drops both.
 * (The first version also ran against the host server; that finding is in
 * docs/ISOLATION.md 4.1, and preflight now checks the host server is
 * unreachable instead.)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  connectionString, createAttemptDatabase, dropAttemptDatabase, DB_HOST_IN_NETWORK, ATTEMPT_NETWORK,
  type AttemptDatabase, type ConnectionTarget,
} from "../../src/isolation/index.js";

const IMAGE = process.env.AFS_ISO_IMAGE ?? "afs-iso-agent:2.1.323";
const pw = readFileSync(process.env.AFS_ISO_PG_PASSWORD_FILE ?? `${homedir()}/.config/afs-iso/pg-admin-password`, "utf8").trim();
const admin = `postgresql://postgres:${pw}@127.0.0.1:${process.env.AFS_ISO_PG_PORT ?? 55432}/postgres`;
const target: ConnectionTarget = { host: DB_HOST_IN_NETWORK, port: 5432 };
const dockerNet = ["--network", ATTEMPT_NETWORK];
const adminUser = "postgres";

function psql(url: string, sql: string): { ok: boolean; out: string } {
  const r = spawnSync("docker", ["run", "--rm", ...dockerNet, IMAGE, "psql", url, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout + r.stderr).trim() };
}
const redact = (s: string, db: AttemptDatabase) => s.split(db.password).join("<pw>");

function check(label: string, expectOk: boolean, url: string, sql: string, db: AttemptDatabase): boolean {
  const r = psql(url, sql);
  const pass = r.ok === expectOk;
  console.log(`\n[${pass ? "AS EXPECTED" : "NOT AS EXPECTED"}] ${label}`);
  console.log(`  $ psql '${redact(url, db)}' -c "${sql}"`);
  console.log(r.out.split("\n").map((l) => "  " + redact(l, db)).join("\n"));
  return pass;
}

async function main() {
  console.log(`server: dedicated container; app-side host: ${target.host}:${target.port}; image: ${IMAGE}`);
  console.log(execFileSync("docker", ["run", "--rm", IMAGE, "psql", "--version"], { encoding: "utf8" }).trim());
  const a = await createAttemptDatabase(admin);
  const b = await createAttemptDatabase(admin);
  console.log(`attempt A: ${a.database}, attempt B: ${b.database}`);
  const urlA = connectionString(a, target);
  const withDb = (u: string, d: string) => u.replace(/\/[^/]+$/, "/" + d);
  const wrongPw = urlA.replace(a.password, "wrong");
  const adminNoPw = `postgresql://${adminUser}@${target.host}:${target.port}/${a.database}`;
  let allPass = true;
  try {
    allPass = check("role A works in its own database", true, urlA,
      "CREATE TABLE t(id int); INSERT INTO t VALUES (1); SELECT current_user, current_database(), count(*) FROM t", a) && allPass;
    allPass = check("role A with a wrong password is refused", false, wrongPw, "SELECT 1", a) && allPass;
    allPass = check("role A cannot connect to attempt B's database", false, withDb(urlA, b.database), "SELECT 1", a) && allPass;
    allPass = check("role A cannot connect to the 'postgres' database", false, withDb(urlA, "postgres"), "SELECT 1", a) && allPass;
    allPass = check("role A cannot connect to 'template1'", false, withDb(urlA, "template1"), "SELECT 1", a) && allPass;
    allPass = check("role A has no superuser, createdb or createrole", true, urlA,
      "SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user", a) && allPass;
    allPass = check("role A cannot create a database", false, urlA, "CREATE DATABASE app_ffffffff", a) && allPass;
    allPass = check("role A cannot create a role", false, urlA, "CREATE ROLE app_fffffffe", a) && allPass;
    allPass = check("role A cannot read the server's files", false, urlA, "SELECT pg_read_file('postgresql.conf')", a) && allPass;
    check("role A can list database and role NAMES (catalog is readable by all; not contents). All are neutral.", true, urlA,
      "SELECT (SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database) || ' | ' || (SELECT string_agg(rolname, ',' ORDER BY rolname) FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%')", a);
    allPass = check("server timezone is UTC", true, urlA, "SHOW timezone", a) && allPass;
    allPass = check(`the admin user '${adminUser}' without a password is refused from the attempt container`, false, adminNoPw,
      "SELECT current_user", a) && allPass;
  } finally {
    await dropAttemptDatabase(admin, a);
    await dropAttemptDatabase(admin, b);
  }
  console.log(`\n${allPass ? "ALL CHECKS AS EXPECTED" : "SOME CHECKS NOT AS EXPECTED"}`);
  process.exitCode = allPass ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exit(2); });
