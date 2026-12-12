import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attemptPaths, assertOutsideRepo, startAgentContainer, wrapAgentCommand, verificationCommand, findCredentials,
  containerName, newAttemptDbName, connectionString, NAME_PATTERN, AGENT_GROUP_ROLE, DB_HOST_IN_NETWORK, ATTEMPT_NETWORK,
  removeEscapingSymlinks, scrubSavedConfig,
} from "../../src/isolation/index.js";

test("attempt paths live under the study root, saved data apart from live workspaces", () => {
  const p = attemptPaths("/Users/o/afs-study", "b1-drizzle-t3-r2");
  assert.equal(p.workspace, "/Users/o/afs-study/attempts/b1-drizzle-t3-r2/workspace");
  assert.equal(p.savedWorkspace, "/Users/o/afs-study/saved/b1-drizzle-t3-r2/workspace");
  assert.throws(() => attemptPaths("/x", "../escape"));
});

test("the study root may not overlap the repository", () => {
  assert.throws(() => assertOutsideRepo("/r/repo/runs/v2", "/r/repo"));
  assert.throws(() => assertOutsideRepo("/r", "/r/repo"));
  assert.doesNotThrow(() => assertOutsideRepo("/r/afs-study", "/r/repo"));
  assert.doesNotThrow(() => assertOutsideRepo("/r/repo-study", "/r/repo"));
});

test("agent container: the workspace is the only mount, no token in the arguments", () => {
  const { command, args } = startAgentContainer({ attemptId: "a1", workspaceHostPath: "/s/attempts/a1/workspace" });
  assert.equal(command, "docker");
  assert.equal(args.filter((a) => a === "--mount").length, 1);
  assert.ok(!args.includes("-v") && !args.includes("--volume"));
  assert.ok(args.includes("type=bind,source=/s/attempts/a1/workspace,target=/workspace"));
  assert.ok(!args.join(" ").includes("TOKEN"));
  const exec = wrapAgentCommand({ attemptId: "a1", agentArgs: ["-p", "hi"] }).args;
  assert.equal(exec[exec.indexOf("-e") + 1], "CLAUDE_CODE_OAUTH_TOKEN", "name only; docker copies the value from the harness environment");
  assert.deepEqual(exec.slice(-3), ["claude", "-p", "hi"]);
});

const NEUTRAL = (s: string) => !/afs|iso|study|drizzle|prisma|kysely|typeorm|task|sentinel|block|rep/i.test(s);

test("names the agent can see are neutral: container names, host name, network, database host, database and role", () => {
  for (const id of ["b1-drizzle-t3-r2", "b5-typeorm-t5-r5", "sentinel-1"]) {
    for (const role of ["agent", "app"] as const) {
      const n = containerName(id, role);
      assert.match(n, /^[ca][0-9a-f]{12}$/, "a letter and a hash, nothing from the attempt id");
    }
  }
  assert.notEqual(containerName("x", "agent"), containerName("y", "agent"));
  const args = startAgentContainer({ attemptId: "b1-drizzle-t3-r2", workspaceHostPath: "/s/w" }).args;
  assert.equal(args[args.indexOf("--hostname") + 1], "app");
  for (const n of [DB_HOST_IN_NETWORK, ATTEMPT_NETWORK, AGENT_GROUP_ROLE]) assert.ok(NEUTRAL(n), n);
  const names = new Set(Array.from({ length: 50 }, () => newAttemptDbName()));
  assert.equal(names.size, 50);
  for (const n of names) assert.match(n, NAME_PATTERN);
  const url = connectionString({ database: "app_0a1b2c3d", role: "app_0a1b2c3d", password: "p@ss" }, { host: DB_HOST_IN_NETWORK, port: 5432 });
  assert.equal(url, "postgresql://app_0a1b2c3d:p%40ss@db:5432/app_0a1b2c3d");
  assert.ok(NEUTRAL(url.replace("postgresql", "")));
});

test("verification commands: app container, workspace only, TZ=UTC, dev port on 127.0.0.1", () => {
  const base = { attemptId: "a1", workspaceHostPath: "/s/w", databaseUrl: "postgresql://u:p@db:5432/d" };
  for (const step of ["setup", "build", "dev"] as const) {
    const { args } = verificationCommand({ ...base, step, hostPort: 41001 });
    assert.equal(args.filter((a) => a === "--mount").length, 1);
    assert.ok(args.includes("TZ=UTC"));
    assert.ok(args.includes("DATABASE_URL=postgresql://u:p@db:5432/d"));
    assert.ok(!args.join(" ").includes("TOKEN"));
  }
  assert.deepEqual(verificationCommand({ ...base, step: "setup" }).args.slice(-3), ["npm", "run", "db:setup"]);
  const dev = verificationCommand({ ...base, step: "dev", hostPort: 41001 }).args;
  assert.ok(dev.includes("127.0.0.1:41001:3000") && dev.includes("-d"));
  assert.throws(() => verificationCommand({ ...base, step: "dev" }));
});

test("credential scan finds token-shaped strings and database URLs with passwords", () => {
  assert.equal(findCredentials("sk-ant-oat01-" + "a".repeat(40)).length, 1);
  assert.equal(findCredentials("postgresql://app_0a1b2c3d:0123456789abcdef@db:5432/app_0a1b2c3d").length, 1);
  assert.equal(findCredentials("nothing here").length, 0);
});

test("symlinks that leave the workspace are removed before any host-side copy; inside links stay", () => {
  const root = mkdtempSync(join(tmpdir(), "afs-unit-ws."));
  try {
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(root, "node_modules/pkg"));
    writeFileSync(join(root, "node_modules/pkg/cli.js"), "");
    symlinkSync("../pkg/cli.js", join(root, "node_modules/.bin/pkg"));
    symlinkSync("/etc/passwd", join(root, "src/abs"));
    symlinkSync("../../../outside", join(root, "src/rel-escape"));
    symlinkSync("/workspace/src", join(root, "abs-inside"));
    const removed = removeEscapingSymlinks(root);
    assert.deepEqual(removed.map((r) => r.path).sort(), ["abs-inside", "src/abs", "src/rel-escape"]);
    assert.ok(existsSync(join(root, "node_modules/.bin/pkg")));
    assert.deepEqual(readdirSync(join(root, "src")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("account data is scrubbed from a saved configuration folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "afs-unit-cfg."));
  try {
    mkdirSync(join(dir, "backups"));
    writeFileSync(join(dir, ".credentials.json"), "{}");
    const state = { numStartups: 1, userID: "abc", oauthAccount: { emailAddress: "a@b.c", organizationUuid: "o" }, projects: { "/workspace": { allowedTools: [] } } };
    writeFileSync(join(dir, ".claude.json"), JSON.stringify(state));
    writeFileSync(join(dir, "backups/.claude.json.backup.1"), JSON.stringify({ userID: "abc" }));
    const removed = scrubSavedConfig(dir);
    assert.ok(removed.includes(".credentials.json"));
    assert.ok(!existsSync(join(dir, ".credentials.json")));
    const after = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf8"));
    assert.deepEqual(after, { numStartups: 1, projects: { "/workspace": { allowedTools: [] } } });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "backups/.claude.json.backup.1"), "utf8")), {});
    assert.doesNotMatch(readFileSync(join(dir, ".claude.json"), "utf8"), /a@b\.c|abc/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
