/**
 * Where attempt files live, and the docker command lines for an attempt.
 * Pure functions: they build paths and argument lists; the harness runs them.
 * See docs/ISOLATION.md, "Workspace and filesystem".
 *
 * Layout on the host (studyRoot is outside the repository):
 *   <studyRoot>/attempts/<id>/workspace     bind-mounted at /workspace in the agent container
 *   <studyRoot>/saved/<id>/workspace        the workspace, moved here after the attempt
 *   <studyRoot>/saved/<id>/config           the agent's configuration folder, copied out of the container
 *   <studyRoot>/saved/<id>/transcripts/     one stream-json file per invocation
 *
 * Each container mounts only its own workspace, so no container can see
 * another attempt, saved data, the repository, tests or reference apps.
 *
 * Names visible inside a container (its host name, the names other
 * containers resolve to, the database host) are neutral. Container names are
 * a hash of the attempt id; the harness keeps the mapping.
 */
import { createHash } from "node:crypto";
import { posix as path } from "node:path";

export const AGENT_IMAGE = "afs-iso-agent:2.1.323";
export const ATTEMPT_NETWORK = "appnet";
export const DB_HOST_IN_NETWORK = "db";
export const DB_PORT_IN_NETWORK = 5432;
export const CONTAINER_WORKSPACE = "/workspace";
export const CONTAINER_HOME = "/home/node";
export const CONTAINER_CONFIG_DIR = "/home/node/.claude-config";
/** Docker label on every container the isolation code starts, for cleanup. */
export const CONTAINER_LABEL = "afs.iso=1";

export interface AttemptPaths {
  workspace: string;
  savedRoot: string;
  savedWorkspace: string;
  savedConfig: string;
  savedTranscripts: string;
}

export function attemptPaths(studyRoot: string, attemptId: string): AttemptPaths {
  if (!/^[A-Za-z0-9_.-]+$/.test(attemptId) || attemptId.startsWith(".")) throw new Error(`bad attempt id: ${attemptId}`);
  const savedRoot = path.join(studyRoot, "saved", attemptId);
  return {
    workspace: path.join(studyRoot, "attempts", attemptId, "workspace"),
    savedRoot,
    savedWorkspace: path.join(savedRoot, "workspace"),
    savedConfig: path.join(savedRoot, "config"),
    savedTranscripts: path.join(savedRoot, "transcripts"),
  };
}

/** Refuses a study root inside the repository (or the repository inside it). */
export function assertOutsideRepo(studyRoot: string, repoRoot: string): void {
  const a = path.resolve(studyRoot) + "/";
  const b = path.resolve(repoRoot) + "/";
  if (a.startsWith(b) || b.startsWith(a)) throw new Error(`study root ${studyRoot} overlaps the repository ${repoRoot}`);
}

/** Neutral container name: "c" (agent) or "a" (app) and 12 hex digits of a hash of the attempt id. */
export function containerName(attemptId: string, role: "agent" | "app"): string {
  const h = createHash("sha256").update(attemptId).digest("hex").slice(0, 12);
  return `${role === "agent" ? "c" : "a"}${h}`;
}

/** A command the harness runs: `spawn(cmd.command, cmd.args)`. */
export interface Command { command: string; args: string[] }

const common = (workspaceHostPath: string) => [
  "--init", // a real PID 1 that reaps killed processes
  "--network", ATTEMPT_NETWORK,
  "--hostname", "app",
  "--label", CONTAINER_LABEL,
  "--mount", `type=bind,source=${workspaceHostPath},target=${CONTAINER_WORKSPACE}`,
  "--workdir", CONTAINER_WORKSPACE,
  "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges",
  "--pids-limit", "2048",
  "-e", "TZ=UTC",
];

/**
 * Starts the long-lived agent container of one attempt. Every invocation
 * (first prompt and recovery prompts) is a `docker exec` into it, so the
 * session and configuration folder persist for this attempt only. No
 * credential is set here; it is passed per exec (wrapAgentCommand).
 */
export function startAgentContainer(o: { attemptId: string; workspaceHostPath: string; image?: string }): Command {
  return {
    command: "docker",
    args: ["run", "-d", "--rm", "--name", containerName(o.attemptId, "agent"), ...common(o.workspaceHostPath), o.image ?? AGENT_IMAGE, "sleep", "infinity"],
  };
}

/**
 * Wraps one agent invocation to run inside the attempt's container.
 * `-e CLAUDE_CODE_OAUTH_TOKEN` without a value copies the token from the
 * harness's own environment, so it never appears in an argument list or in
 * `docker inspect`. `agentArgs` are the CLI's arguments (model, effort, output
 * format), chosen by the harness. The prompt goes in on stdin, which `-i`
 * forwards, so that no process in the container has it on its command line.
 */
export function wrapAgentCommand(o: { attemptId: string; agentArgs: string[]; binary?: string }): Command {
  return {
    command: "docker",
    args: ["exec", "-i", "-e", "CLAUDE_CODE_OAUTH_TOKEN", "--workdir", CONTAINER_WORKSPACE,
      containerName(o.attemptId, "agent"), o.binary ?? "claude", ...o.agentArgs],
  };
}

/** Stops every process the agent left running, keeping the container (verification step 1). */
export function stopAgentProcesses(attemptId: string): Command {
  // Kills every process except PID 1 (the init), the container's "sleep infinity" and this shell.
  const script = `keep=" 1 $$ $(pgrep -x -f 'sleep infinity' | tr '\\n' ' ') "; ` +
    `for p in $(ps -e -o pid=); do case "$keep" in *" $p "*) ;; *) kill -KILL "$p" 2>/dev/null ;; esac; done; true`;
  return { command: "docker", args: ["exec", containerName(attemptId, "agent"), "sh", "-c", script] };
}

/** Lists the configuration folder; must print nothing at the start of an attempt. */
export function listConfigCommand(attemptId: string): Command {
  return { command: "docker", args: ["exec", containerName(attemptId, "agent"), "find", CONTAINER_CONFIG_DIR, "-mindepth", "1"] };
}

/** Copies the configuration folder out before the container is removed. */
export function copyConfigOutCommand(attemptId: string, destHostPath: string): Command {
  return { command: "docker", args: ["cp", `${containerName(attemptId, "agent")}:${CONTAINER_CONFIG_DIR}/.`, destHostPath] };
}

export function removeContainerCommand(attemptId: string, role: "agent" | "app"): Command {
  return { command: "docker", args: ["rm", "-f", containerName(attemptId, role)] };
}

export type VerificationStep = "setup" | "build" | "dev";

/**
 * One verification step (DESIGN section 5) in an app container that mounts
 * only the workspace, with TZ=UTC and the attempt's DATABASE_URL:
 *   "setup": `npm run db:setup`, no terminal attached, removed when done.
 *   "build": `npm run build`, removed when done.
 *   "dev":   `npm run dev` detached, port 3000 published on 127.0.0.1:<hostPort>.
 *            Restart it with removeContainerCommand(id, "app") and this again.
 * The tests run on the host against http://127.0.0.1:<hostPort>; the app
 * container never sees them, and agent-written code never runs on the host.
 */
export function verificationCommand(o: {
  attemptId: string;
  workspaceHostPath: string;
  step: VerificationStep;
  databaseUrl: string;
  hostPort?: number;
  extraEnv?: Record<string, string>;
  image?: string;
}): Command {
  const env = { DATABASE_URL: o.databaseUrl, ...(o.extraEnv ?? {}) };
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const npm = { setup: ["npm", "run", "db:setup"], build: ["npm", "run", "build"], dev: ["npm", "run", "dev"] }[o.step];
  const mode = o.step === "dev"
    ? ["-d", "--name", containerName(o.attemptId, "app"), "-p", `127.0.0.1:${o.hostPort ?? 3000}:3000`]
    : [];
  if (o.step === "dev" && !o.hostPort) throw new Error("dev step needs hostPort");
  return {
    command: "docker",
    args: ["run", "--rm", ...mode, ...common(o.workspaceHostPath), ...envArgs, o.image ?? AGENT_IMAGE, ...npm],
  };
}

/**
 * Credential-shaped strings, for the scan before a transcript is published
 * (DESIGN section 12). The agent's environment holds the token, so the agent
 * can print it; this finds it if it did.
 */
export const CREDENTIAL_PATTERNS: RegExp[] = [
  /sk-ant-[a-z]{2,4}\d{0,2}-[A-Za-z0-9_-]{20,}/g,
  /postgres(?:ql)?:\/\/[^:\s/]+:[^@\s]{8,}@/g,
];

export function findCredentials(text: string): string[] {
  const hits: string[] = [];
  for (const re of CREDENTIAL_PATTERNS) for (const m of text.matchAll(re)) hits.push(m[0].slice(0, 16) + "...");
  return hits;
}
