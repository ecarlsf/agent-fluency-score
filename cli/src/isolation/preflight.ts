/**
 * Pre-flight checks before a study session (DESIGN section 6, "Environment").
 * Each returns a list of problems; empty means pass.
 */
import { spawnSync } from "node:child_process";
import pg from "pg";
import { AGENT_IMAGE, ATTEMPT_NETWORK } from "./container.js";

/** Addresses through which a Docker Desktop container reaches the Mac. */
export const HOST_ADDRESSES = ["host.docker.internal", "gateway.docker.internal", "192.168.65.254"];

/**
 * From a throwaway container on the attempt network, tries the host's
 * PostgreSQL port (default 5432) at every host address. Any answer is a
 * problem: the host server is reachable from attempts (docs/ISOLATION.md 4.1).
 */
export function checkHostDatabaseUnreachable(o: { port?: number; image?: string } = {}): string[] {
  const port = o.port ?? 5432;
  const script = HOST_ADDRESSES.map((h) => `pg_isready -q -t 3 -h ${h} -p ${port}; echo "${h} $?"`).join("; ");
  const r = spawnSync("docker", ["run", "--rm", "--network", ATTEMPT_NETWORK, o.image ?? AGENT_IMAGE, "sh", "-c", script], { encoding: "utf8" });
  if (r.status !== 0) return [`could not run the reachability probe: ${(r.stderr || r.stdout).trim()}`];
  const problems: string[] = [];
  for (const line of r.stdout.trim().split("\n")) {
    const [host, code] = line.split(" ");
    // pg_isready: 0 accepting, 1 rejecting, 2 no response, 3 bad parameters
    if (code === "0" || code === "1") problems.push(`host PostgreSQL answers at ${host}:${port} from an attempt container (pg_isready ${code})`);
  }
  return problems;
}

/** The dedicated server's timezone must be UTC (start-db.sh sets it). */
export async function checkDedicatedServerTimezone(adminUrl: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    const tz = (await c.query("SHOW timezone")).rows[0].TimeZone as string;
    const logTz = (await c.query("SHOW log_timezone")).rows[0].log_timezone as string;
    const problems: string[] = [];
    if (tz !== "UTC") problems.push(`dedicated server timezone is ${tz}, expected UTC`);
    if (logTz !== "UTC") problems.push(`dedicated server log_timezone is ${logTz}, expected UTC`);
    return problems;
  } finally {
    await c.end();
  }
}

export async function preflight(o: { adminUrl: string; hostDbPort?: number; image?: string }): Promise<string[]> {
  return [
    ...checkHostDatabaseUnreachable({ port: o.hostDbPort, image: o.image }),
    ...(await checkDedicatedServerTimezone(o.adminUrl)),
  ];
}
