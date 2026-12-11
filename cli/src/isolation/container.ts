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
 * Each agent container mounts only its own workspace, so no container can
 * see another attempt, saved data, the repository, tests or reference apps.
 */
import { posix as path } from "node:path";

export const AGENT_IMAGE = "afs-iso-agent:2.1.323";
export const ATTEMPT_NETWORK = "afs_iso_net";
export const DB_HOST_IN_NETWORK = "afs-iso-pg";
export const CONTAINER_WORKSPACE = "/workspace";
export const CONTAINER_HOME = "/home/node";
export const CONTAINER_CONFIG_DIR = "/home/node/.claude-config";

export interface AttemptPaths {
  workspace: string;
  savedRoot: string;
  savedWorkspace: string;
  savedConfig: string;
  savedTranscripts: string;
}

export function attemptPaths(studyRoot: string, attemptId: string): AttemptPaths {
  if (!/^[A-Za-z0-9_.-]+$/.test(attemptId)) throw new Error(`bad attempt id: ${attemptId}`);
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

export function containerName(attemptId: string, role: "agent" | "app"): string {
  return `afs_iso_${role}_${attemptId.replace(/[^A-Za-z0-9_.-]/g, "_")}`;
}

/**
 * `docker run` for the long-lived agent container of one attempt. Every
 * invocation (first prompt and recovery prompts) is a `docker exec` into it,
 * so the session and configuration folder persist for the attempt only.
 * No credential is set here; it is passed per exec (agentExecArgs).
 */
export function agentContainerArgs(o: { attemptId: string; workspaceHostPath: string; image?: string }): string[] {
  return [
    "run", "-d", "--rm",
    "--name", containerName(o.attemptId, "agent"),
    "--network", ATTEMPT_NETWORK,
    // Docker Desktop resolves host.docker.internal by default; point it at the
    // container itself. The gateway address still reaches the host (see docs).
    "--add-host", "host.docker.internal:127.0.0.1",
    "--mount", `type=bind,source=${o.workspaceHostPath},target=${CONTAINER_WORKSPACE}`,
    "--workdir", CONTAINER_WORKSPACE,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--pids-limit", "2048",
    o.image ?? AGENT_IMAGE,
    "sleep", "infinity",
  ];
}

export interface AgentExecOptions {
  attemptId: string;
  /** Arguments after `claude`, chosen by the harness (prompt, model, effort, output format...). */
  claudeArgs: string[];
}

/**
 * `docker exec` for one invocation. `-e CLAUDE_CODE_OAUTH_TOKEN` without a
 * value copies it from the harness's own environment, so the token never
 * appears in an argument list or in `docker inspect`. The harness sets it
 * from the owner's secret store (docs/ISOLATION.md, owner steps).
 */
export function agentExecArgs(o: AgentExecOptions): string[] {
  return [
    "exec", "-i",
    "-e", "CLAUDE_CODE_OAUTH_TOKEN",
    "--workdir", CONTAINER_WORKSPACE,
    containerName(o.attemptId, "agent"),
    "claude", ...o.claudeArgs,
  ];
}

/** Copies the configuration folder out before the container is removed. */
export function copyConfigOutArgs(attemptId: string, destHostPath: string): string[] {
  return ["cp", `${containerName(attemptId, "agent")}:${CONTAINER_CONFIG_DIR}/.`, destHostPath];
}

/** Lists the configuration folder at start, to confirm it is empty. */
export function listConfigArgs(attemptId: string): string[] {
  return ["exec", containerName(attemptId, "agent"), "find", CONTAINER_CONFIG_DIR, "-mindepth", "1"];
}

/**
 * The harness's verification (DESIGN section 5) runs the app in a separate
 * container that also mounts only the workspace. The agent-written code never
 * runs on the host. The tests stay on the host and reach the app over HTTP on
 * 127.0.0.1:<hostPort>; the app container never sees them.
 */
export function appContainerArgs(o: {
  attemptId: string;
  workspaceHostPath: string;
  hostPort: number;
  env: Record<string, string>;
  command: string[];
  image?: string;
}): string[] {
  const envArgs = Object.entries(o.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return [
    "run", "--rm", "-d",
    "--name", containerName(o.attemptId, "app"),
    "--network", ATTEMPT_NETWORK,
    "--add-host", "host.docker.internal:127.0.0.1",
    "--mount", `type=bind,source=${o.workspaceHostPath},target=${CONTAINER_WORKSPACE}`,
    "--workdir", CONTAINER_WORKSPACE,
    "-p", `127.0.0.1:${o.hostPort}:3000`,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    ...envArgs,
    o.image ?? AGENT_IMAGE,
    ...o.command,
  ];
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
