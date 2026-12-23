/**
 * The real Isolation: one container per attempt, a dedicated database server,
 * the fixed failure-output cleaner and the void checks from cli/src/isolation/.
 * This file only connects the two; the mechanics and their proofs are in
 * cli/src/isolation/ and docs/ISOLATION.md.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import {
  AGENT_IMAGE, attemptPaths, cleanFailureOutput, copyConfigOutCommand, CONTAINER_HOME, CONTAINER_WORKSPACE,
  dropAttemptDatabase, listConfigCommand, moveWorkspaceToSaved, parseTranscript, preflight, pruneSavedWorkspace,
  provisionAttemptDatabase, removeContainerCommand, removeEscapingSymlinks, resetAttemptDatabase,
  runIsolationChecks, scrubSavedConfig, snapshotDirectory, startAgentContainer, stopAgentProcesses,
  verificationCommand, wrapAgentCommand,
  type AttemptDatabase, type AttemptPaths, type Command,
} from "../isolation/index.js";
import type { Isolation } from "./isolation.js";

export interface ContainerIsolationOptions {
  /** Admin connection to the dedicated database server (as seen from the host). */
  adminUrl: string;
  /** Port probed by the pre-flight check for the host's own PostgreSQL. Default 5432. */
  hostDbPort?: number;
  image?: string;
}

export const DEFAULT_ADMIN_PORT = 55432;

/** Admin URL from the password file that start-db.sh writes. */
export function defaultAdminUrl(): string {
  if (process.env.AFS_ISO_ADMIN_URL) return process.env.AFS_ISO_ADMIN_URL;
  const pwFile = process.env.AFS_ISO_PG_PASSWORD_FILE ?? path.join(os.homedir(), ".config/afs-iso/pg-admin-password");
  const pw = fs.readFileSync(pwFile, "utf-8").trim();
  const port = process.env.AFS_ISO_PG_PORT ?? String(DEFAULT_ADMIN_PORT);
  return `postgresql://postgres:${pw}@127.0.0.1:${port}/postgres`;
}

export function dockerReachable(): boolean {
  return spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { stdio: "ignore", timeout: 15000 }).status === 0;
}

function run(cmd: Command, opts: { allowFail?: boolean } = {}): string {
  const r = spawnSync(cmd.command, cmd.args, { encoding: "utf-8", timeout: 120_000 });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`${cmd.command} ${cmd.args.slice(0, 3).join(" ")} failed (${r.status}): ${(r.stderr || r.stdout).trim()}`);
  }
  return r.stdout;
}

/** Event lines of a harness transcript, as the raw stream the parser expects. */
function rawStreamFrom(transcriptFile: string): string {
  const out: string[] = [];
  for (const line of fs.readFileSync(transcriptFile, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (j.event) out.push(JSON.stringify(j.event));
      else if (typeof j.raw === "string") out.push(j.raw);
    } catch { out.push(line); }
  }
  return out.join("\n");
}

export function createContainerIsolation(o: ContainerIsolationOptions): Isolation {
  const state = new Map<string, { paths: AttemptPaths; db?: AttemptDatabase }>();
  const get = (id: string) => {
    const s = state.get(id);
    if (!s) throw new Error(`no isolation state for ${id}`);
    return s;
  };
  const withAdmin = async <T>(database: string | undefined, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const url = new URL(o.adminUrl);
    if (database) url.pathname = "/" + database;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    try { return await fn(c); } finally { await c.end(); }
  };

  return {
    name: "container-per-attempt",
    isTestDefault: false,

    cleanFailureOutput(text, ctx) {
      return cleanFailureOutput(text, {
        kind: ctx?.kind ?? "test",
        knownRoots: ctx?.workspace ? { [ctx.workspace]: "." } : undefined,
        serverLog: ctx?.serverLog,
      });
    },

    async preflight() {
      const problems = await preflight({ adminUrl: o.adminUrl, hostDbPort: o.hostDbPort, image: o.image });
      return { ok: problems.length === 0, problems };
    },

    async agentNodeVersion() {
      const r = spawnSync("docker", ["run", "--rm", o.image ?? AGENT_IMAGE, "node", "--version"], { encoding: "utf-8", timeout: 60000 });
      return r.status === 0 ? r.stdout.trim() : null;
    },

    async databaseServerVersion() {
      return withAdmin(undefined, async (c) => (await c.query("SHOW server_version")).rows[0].server_version as string);
    },

    workspacePath(workRoot, neutralId) {
      const paths = attemptPaths(workRoot, neutralId);
      state.set(neutralId, { paths });
      return paths.workspace;
    },

    async createDatabase({ neutralId }) {
      const { db, connectionString } = await provisionAttemptDatabase(o.adminUrl);
      get(neutralId).db = db;
      const timezone = await withAdmin(db.database, async (c) => (await c.query("SHOW timezone")).rows[0].TimeZone as string);
      return { databaseName: db.database, databaseUrl: connectionString, timezone };
    },
    async resetDatabase({ neutralId }) {
      const s = get(neutralId);
      if (!s.db) throw new Error("no database to reset");
      await resetAttemptDatabase(o.adminUrl, s.db);
    },
    async dropDatabase({ neutralId }) {
      const s = state.get(neutralId);
      if (s?.db) await dropAttemptDatabase(o.adminUrl, s.db);
    },

    async prepareAttempt({ workspace, neutralId }) {
      const s = get(neutralId);
      if (s.paths.workspace !== workspace) throw new Error("workspace is not where the isolation layer put it");
      run(startAgentContainer({ attemptId: neutralId, workspaceHostPath: workspace, image: o.image }));
      const listing = run(listConfigCommand(neutralId)).trim();
      if (listing) throw new Error(`agent configuration folder is not empty at the start:\n${listing}`);
    },

    wrapAgentSpawn(_command, args, ctx) {
      return wrapAgentCommand({ attemptId: ctx.neutralId, agentArgs: args });
    },

    stopAgentProcesses({ neutralId }) {
      run(stopAgentProcesses(neutralId), { allowFail: true });
    },
    stopApp({ neutralId }) {
      run(removeContainerCommand(neutralId, "app"), { allowFail: true });
    },

    wrapVerifyCommand(kind, _command, _args, ctx) {
      const step = kind === "db_setup" ? "setup" : kind;
      const cmd = verificationCommand({
        attemptId: ctx.neutralId, workspaceHostPath: ctx.workspace, step,
        databaseUrl: ctx.databaseUrl, hostPort: ctx.port, image: o.image,
      });
      // Run `dev` attached so the harness owns the process and its log; stopApp removes the container.
      return { command: cmd.command, args: cmd.args.filter((a) => a !== "-d") };
    },

    async finishAttempt({ workspace, neutralId, transcriptFiles }) {
      const s = get(neutralId);
      const paths = s.paths;
      fs.mkdirSync(paths.savedConfig, { recursive: true });
      fs.mkdirSync(paths.savedTranscripts, { recursive: true });
      run(copyConfigOutCommand(neutralId, paths.savedConfig), { allowFail: true });
      run(removeContainerCommand(neutralId, "agent"), { allowFail: true });
      run(removeContainerCommand(neutralId, "app"), { allowFail: true });
      const symlinks = removeEscapingSymlinks(workspace);

      const raw = transcriptFiles.filter((f) => fs.existsSync(f)).map(rawStreamFrom);
      raw.forEach((text, i) => fs.writeFileSync(path.join(paths.savedTranscripts, `inv${i + 1}.jsonl`), text + "\n"));
      const transcript = parseTranscript(raw.join("\n"));

      moveWorkspaceToSaved(paths);
      const claudeJsonPath = path.join(paths.savedConfig, ".claude.json");
      const result = runIsolationChecks({
        transcript,
        paths: { workspaceRoot: CONTAINER_WORKSPACE, homeDir: CONTAINER_HOME },
        configBefore: {},
        configAfter: snapshotDirectory(paths.savedConfig),
        claudeJsonBefore: undefined,
        claudeJsonAfter: fs.existsSync(claudeJsonPath) ? JSON.parse(fs.readFileSync(claudeJsonPath, "utf-8")) : undefined,
      });
      const scrubbed = scrubSavedConfig(paths.savedConfig);
      // Saves disk only, so a failure here must not turn a good attempt into a void.
      let pruned: string[] | string;
      try { pruned = pruneSavedWorkspace(paths); } catch (e: any) { pruned = `failed: ${e?.message ?? e}`; }
      return {
        outsidePaths: result.report.pathsOutsideWorkspace.map((p) => (p as any).path ?? String(p)),
        voids: result.voids,
        report: { ...result.report, removedSymlinks: symlinks, scrubbedConfigKeys: scrubbed, prunedFolders: pruned },
        savedWorkspace: paths.savedWorkspace,
      };
    },
  };
}
