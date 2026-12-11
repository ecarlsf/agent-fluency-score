import { execFileSync } from "child_process";
import { pgUser, tryExec } from "./shell.js";

export function pgHost(): string { return process.env.PGHOST || "localhost"; }
export function pgPort(): string { return process.env.PGPORT || "5432"; }

export function databaseUrl(dbName: string): string {
  return `postgresql://${pgUser()}@${pgHost()}:${pgPort()}/${dbName}`;
}

function admin(args: string[]): void {
  execFileSync(args[0], ["-h", pgHost(), "-p", pgPort(), "-U", pgUser(), ...args.slice(1)], {
    stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
  });
}
export function postgresReachable(): boolean {
  return tryExec("psql", ["-h", pgHost(), "-p", pgPort(), "-U", pgUser(), "-d", "postgres", "-tAc", "select 1"]) === "1";
}

export function postgresVersion(): string | null {
  return tryExec("psql", ["-h", pgHost(), "-p", pgPort(), "-U", pgUser(), "-d", "postgres", "-tAc", "show server_version"]);
}

export function dropDb(name: string): void {
  admin(["dropdb", "--if-exists", "--force", name]);
}
export function createDb(name: string): void {
  admin(["createdb", name]);
}
export function resetDb(name: string): void {
  dropDb(name);
  createDb(name);
}

/** Make every connection to this database use UTC, whatever the server default is. */
export function setDbTimezoneUtc(name: string): void {
  admin(["psql", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `ALTER DATABASE "${name}" SET timezone TO 'UTC'`]);
}

export function databaseTimezone(name: string): string | null {
  return tryExec("psql", ["-h", pgHost(), "-p", pgPort(), "-U", pgUser(), "-d", name, "-tAc", "show timezone"]);
}
