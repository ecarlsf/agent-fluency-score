import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attemptPaths, assertOutsideRepo, agentContainerArgs, agentExecArgs, appContainerArgs, findCredentials,
  attemptDbName, connectionString,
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
  const args = agentContainerArgs({ attemptId: "a1", workspaceHostPath: "/s/attempts/a1/workspace" });
  assert.equal(args.filter((a) => a === "--mount").length, 1);
  assert.ok(!args.includes("-v") && !args.includes("--volume"));
  assert.ok(args.includes("type=bind,source=/s/attempts/a1/workspace,target=/workspace"));
  assert.ok(!args.join(" ").includes("TOKEN"));
  const exec = agentExecArgs({ attemptId: "a1", claudeArgs: ["-p", "hi"] });
  const i = exec.indexOf("-e");
  assert.equal(exec[i + 1], "CLAUDE_CODE_OAUTH_TOKEN", "name only; docker copies the value from the harness environment");
});

test("app container: workspace only, port on 127.0.0.1", () => {
  const args = appContainerArgs({ attemptId: "a1", workspaceHostPath: "/s/w", hostPort: 41001, env: { DATABASE_URL: "x" }, command: ["npm", "run", "dev"] });
  assert.equal(args.filter((a) => a === "--mount").length, 1);
  assert.ok(args.includes("127.0.0.1:41001:3000"));
});

test("credential scan finds token-shaped strings and database URLs with passwords", () => {
  assert.equal(findCredentials("sk-ant-oat01-" + "a".repeat(40)).length, 1);
  assert.equal(findCredentials("postgresql://afs_iso_x:0123456789abcdef@afs-iso-pg:5432/afs_iso_x").length, 1);
  assert.equal(findCredentials("nothing here").length, 0);
});

test("database names stay in the afs_iso_ namespace; connection string is URL-safe", () => {
  assert.equal(attemptDbName("B1-Drizzle-T3-R2"), "afs_iso_b1_drizzle_t3_r2");
  assert.throws(() => attemptDbName("---"));
  assert.throws(() => attemptDbName("x".repeat(60)));
  assert.equal(
    connectionString({ database: "afs_iso_a", role: "afs_iso_a", password: "p@ss" }, { host: "afs-iso-pg", port: 5432 }),
    "postgresql://afs_iso_a:p%40ss@afs-iso-pg:5432/afs_iso_a",
  );
});
