/**
 * One database and one database role per attempt (docs/DESIGN.md section 7).
 *
 * The role and the database share one random, neutral name, "app_<8 hex>",
 * so a pg_hba.conf "sameuser" rule can tie each role to its own database.
 * The name says nothing about the study, tool, task or repetition: it reaches
 * the agent through the workspace's environment file and the server catalog.
 * The harness keeps the mapping from attempt to name. Every attempt role is a
 * member of AGENT_GROUP_ROLE, which pg_hba.conf rejects for every other
 * database. See docs/ISOLATION.md for the server setup.
 *
 * The role is created with NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
 * NOBYPASSRLS. It owns its database and that database's public schema, so an
 * ORM can create and drop tables and run migrations. CONNECT on its database
 * is revoked from PUBLIC, so other attempt roles cannot connect to it even on
 * a server whose pg_hba.conf does not enforce "sameuser".
 *
 * These functions need an admin connection (a superuser, or a role with
 * CREATEDB and CREATEROLE). The harness holds it; the agent never sees it.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { DB_HOST_IN_NETWORK, DB_PORT_IN_NETWORK } from "./container.js";

export const NAME_PREFIX = "app_";
/** Names this module creates and will drop: "app_" and 8 lower-case hex digits. */
export const NAME_PATTERN = /^app_[0-9a-f]{8}$/;
export const AGENT_GROUP_ROLE = "app_users";

export interface AttemptDatabase {
  /** Database name; equal to the role name. */
  database: string;
  role: string;
  password: string;
}

export interface ConnectionTarget {
  /** Host as seen from where the app runs, e.g. "db" on the attempt network. */
  host: string;
  port: number;
}

/** A fresh random name, "app_" and 8 hex digits. */
export function newAttemptDbName(): string {
  return NAME_PREFIX + randomBytes(4).toString("hex");
}

function assertOwnName(name: string): void {
  if (!NAME_PATTERN.test(name)) throw new Error(`refusing to touch a name outside the app_<8 hex> namespace: ${name}`);
}

const q = (ident: string) => `"${ident}"`;

/** The connection string written into the attempt workspace's environment. */
export function connectionString(db: AttemptDatabase, target: ConnectionTarget): string {
  return `postgresql://${encodeURIComponent(db.role)}:${encodeURIComponent(db.password)}@${target.host}:${target.port}/${encodeURIComponent(db.database)}`;
}

async function withClient<T>(admin: pg.ClientConfig | string, database: string | undefined, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  let config: pg.ClientConfig;
  if (typeof admin === "string") {
    // pg lets a connection string override a separate "database" field, so
    // the database is set inside the string itself.
    const url = new URL(admin);
    if (database) url.pathname = "/" + encodeURIComponent(database);
    config = { connectionString: url.toString() };
  } else {
    config = { ...admin };
    if (database) config.database = database;
  }
  const client = new pg.Client(config);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Creates the group role that pg_hba.conf names, if missing. It has no rights of its own. */
export async function ensureAgentGroupRole(admin: pg.ClientConfig | string): Promise<void> {
  await withClient(admin, undefined, async (c) => {
    const r = await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [AGENT_GROUP_ROLE]);
    if (r.rowCount === 0) {
      await c.query(`CREATE ROLE ${q(AGENT_GROUP_ROLE)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    }
  });
}

async function createDatabaseFor(admin: pg.ClientConfig | string, name: string): Promise<void> {
  await withClient(admin, undefined, async (c) => {
    await c.query(`CREATE DATABASE ${q(name)} OWNER ${q(name)} TEMPLATE template0 ENCODING 'UTF8'`);
    await c.query(`REVOKE ALL ON DATABASE ${q(name)} FROM PUBLIC`);
    await c.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${q(name)} TO ${q(name)}`);
  });
  // PostgreSQL 14: public schema belongs to the bootstrap superuser and PUBLIC may create in it.
  await withClient(admin, name, async (c) => {
    const where = await c.query("SELECT current_database() AS d");
    if (where.rows[0].d !== name) throw new Error(`connected to ${where.rows[0].d}, expected ${name}`);
    await c.query(`ALTER SCHEMA public OWNER TO ${q(name)}`);
    await c.query(`REVOKE ALL ON SCHEMA public FROM PUBLIC`);
  });
}

/**
 * Creates the attempt's role and database under a new random name. Fails if
 * the name already exists (then call again). The harness records the mapping
 * from its attempt id to the returned name.
 */
export async function createAttemptDatabase(admin: pg.ClientConfig | string, name: string = newAttemptDbName()): Promise<AttemptDatabase> {
  assertOwnName(name);
  const password = randomBytes(24).toString("hex");
  await ensureAgentGroupRole(admin);
  await withClient(admin, undefined, async (c) => {
    await c.query(
      `CREATE ROLE ${q(name)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT ` +
        `CONNECTION LIMIT 32 PASSWORD '${password}'`,
    );
    await c.query(`GRANT ${q(AGENT_GROUP_ROLE)} TO ${q(name)}`);
  });
  await createDatabaseFor(admin, name);
  return { database: name, role: name, password };
}

/** Verification step 2 (DESIGN section 5): drop and recreate the database, keep the role. */
export async function resetAttemptDatabase(admin: pg.ClientConfig | string, db: AttemptDatabase): Promise<void> {
  assertOwnName(db.database);
  await withClient(admin, undefined, (c) => c.query(`DROP DATABASE IF EXISTS ${q(db.database)} WITH (FORCE)`));
  await createDatabaseFor(admin, db.database);
}

/**
 * Creates the database and returns the connection string the workspace gets.
 * target defaults to the dedicated server as seen from an attempt container.
 */
export async function provisionAttemptDatabase(
  admin: pg.ClientConfig | string,
  target: ConnectionTarget = { host: DB_HOST_IN_NETWORK, port: DB_PORT_IN_NETWORK },
): Promise<{ db: AttemptDatabase; connectionString: string }> {
  const db = await createAttemptDatabase(admin);
  return { db, connectionString: connectionString(db, target) };
}

/** Drops the database (closing its sessions) and the role. Safe to call twice. */
export async function dropAttemptDatabase(admin: pg.ClientConfig | string, nameOrDb: string | AttemptDatabase): Promise<void> {
  const name = typeof nameOrDb === "string" ? nameOrDb : nameOrDb.database;
  assertOwnName(name);
  if (name === AGENT_GROUP_ROLE) throw new Error("refusing to drop the group role");
  await withClient(admin, undefined, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${q(name)} WITH (FORCE)`);
    await c.query(`DROP ROLE IF EXISTS ${q(name)}`);
  });
}
