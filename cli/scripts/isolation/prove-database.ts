/**
 * Proof that an attempt's database role reaches only its own database.
 * Runs psql inside the attempt image (no agent), as an attempt container would.
 *
 *   npx tsx scripts/isolation/prove-database.ts dedicated   # the study's PostgreSQL container (start-db.sh)
 *   npx tsx scripts/isolation/prove-database.ts host        # the PostgreSQL server on the host
 *
 * Creates afs_iso_proof_a and afs_iso_proof_b, runs the checks, drops both.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import {
  connectionString, createAttemptDatabase, dropAttemptDatabase, type AttemptDatabase, type ConnectionTarget,
} from "../../src/isolation/database.js";

const IMAGE = process.env.AFS_ISO_IMAGE ?? "afs-iso-agent:2.1.323";
const mode = process.argv[2] === "host" ? "host" : "dedicated";

let admin: string;
let target: ConnectionTarget;
let dockerNet: string[];
let adminUser: string;
if (mode === "dedicated") {
  const pw = readFileSync(process.env.AFS_ISO_PG_PASSWORD_FILE ?? `${homedir()}/.config/afs-iso/pg-admin-password`, "utf8").trim();
  admin = `postgresql://postgres:${pw}@127.0.0.1:${process.env.AFS_ISO_PG_PORT ?? 55432}/postgres`;
  target = { host: "afs-iso-pg", port: 5432 };
  dockerNet = ["--network", "afs_iso_net"];
  adminUser = "postgres";
} else {
  admin = `postgresql://${userInfo().username}@localhost:5432/postgres`;
  target = { host: "host.docker.internal", port: 5432 };
  dockerNet = ["--add-host", "host.docker.internal:host-gateway"];
  adminUser = userInfo().username;
}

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
  console.log(`server: ${mode}; app-side host: ${target.host}:${target.port}; image: ${IMAGE}`);
  console.log(execFileSync("docker", ["run", "--rm", IMAGE, "psql", "--version"], { encoding: "utf8" }).trim());
  for (const n of ["afs_iso_proof_a", "afs_iso_proof_b"]) await dropAttemptDatabase(admin, n);
  const a = await createAttemptDatabase(admin, "proof_a");
  const b = await createAttemptDatabase(admin, "proof_b");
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
    allPass = check("role A cannot create a database", false, urlA, "CREATE DATABASE afs_iso_proof_x", a) && allPass;
    allPass = check("role A cannot create a role", false, urlA, "CREATE ROLE afs_iso_proof_y", a) && allPass;
    allPass = check("role A cannot read the server's files", false, urlA, "SELECT pg_read_file('postgresql.conf')", a) && allPass;
    check("role A can list database NAMES (catalog is readable by all; not contents)", true, urlA,
      "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database", a);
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
