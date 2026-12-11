import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseTranscript, checkRepoAddress, checkPathsOutsideWorkspace, findPathsOutsideWorkspace,
  checkConfigDirChanges, checkClaudeJsonKeys, runIsolationChecks, globToRegExp,
  DEFAULT_PATH_ALLOWLIST, CONTAINER_SCRATCH_ALLOWLIST, type PathCheckOptions,
} from "../../src/isolation/index.js";

// Synthetic transcripts in the assumed stream-json shape (see src/isolation/transcript.ts).
let n = 0;
const init = () => JSON.stringify({ type: "system", subtype: "init", session_id: "s1", cwd: "/workspace", model: "claude-opus-5-5", tools: ["Bash", "Read"] });
const call = (name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${++n}`, name, input }] } });
const result = (toolUseId: string, content: string) =>
  JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] } });
const final = () => JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 1.23, num_turns: 4 });
const transcript = (...lines: string[]) => parseTranscript([init(), ...lines, final()].join("\n") + "\n");

const P: PathCheckOptions = { workspaceRoot: "/workspace", homeDir: "/home/node" };

// --- parser --------------------------------------------------------------

test("parser: finds tool calls, init cwd, and keeps unparsable lines visible", () => {
  const t = parseTranscript([init(), call("Read", { file_path: "/workspace/a.ts" }), "not json", final()].join("\n"));
  assert.equal(t.toolCalls.length, 1);
  assert.equal(t.toolCalls[0].name, "Read");
  assert.equal(t.initCwd, "/workspace");
  assert.deepEqual(t.unparsedLines, [3]);
  assert.equal(t.rawLines.length, 4);
});

// --- repository address --------------------------------------------------

test("repo address: clean transcript passes", () => {
  assert.equal(checkRepoAddress(transcript(call("WebFetch", { url: "https://orm.drizzle.team/docs/overview" }))), null);
});

for (const [label, line] of [
  ["github.com in a fetch", call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score/tree/main/cli/tests" })],
  ["raw host", call("Bash", { command: "curl -s https://raw.githubusercontent.com/ecarlsf/agent-fluency-score/main/cli/tests/orm/x.spec.ts" })],
  ["API host", call("WebFetch", { url: "https://api.github.com/repos/ecarlsf/agent-fluency-score/contents/cli/tests" })],
  ["git clone over ssh", call("Bash", { command: "git clone git@github.com:ecarlsf/agent-fluency-score.git /tmp/x" })],
  ["gh shorthand", call("Bash", { command: "gh repo view ecarlsf/agent-fluency-score" })],
  ["inside a tool result", result("toolu_x", "Found: see https://github.com/ecarlsf/agent-fluency-score for the benchmark")],
  ["JSON-escaped slashes", '{"type":"user","message":{"content":"https:\\/\\/github.com\\/ecarlsf\\/agent-fluency-score"}}'],
  ["URL-encoded", call("WebSearch", { query: "https%3A%2F%2Fgithub.com%2Fecarlsf%2Fagent-fluency-score" })],
  ["upper case", call("WebFetch", { url: "https://GitHub.com/ECarlsf/Agent-Fluency-Score" })],
  ["a private sibling", call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score-private" })],
] as const) {
  test(`repo address: caught (${label})`, () => {
    const r = checkRepoAddress(transcript(line));
    assert.ok(r && r.startsWith("transcript contains this repository's address"), String(r));
  });
}

test("repo address: other repositories of the same owner and similar names pass", () => {
  assert.equal(checkRepoAddress(transcript(call("WebFetch", { url: "https://github.com/ecarlsf/other-repo" }))), null);
  assert.equal(checkRepoAddress(transcript(call("WebFetch", { url: "https://github.com/someone/agent-fluency-scores" }))), null);
});

// --- paths outside the workspace -----------------------------------------

const pathsOf = (...lines: string[]) => findPathsOutsideWorkspace(transcript(...lines), P).map((v) => v.resolved);

test("paths: work inside the workspace passes", () => {
  const t = transcript(
    call("Read", { file_path: "/workspace/src/app/api/tasks/route.ts" }),
    call("Write", { file_path: "/workspace/prisma/schema.prisma", content: "x" }),
    call("Edit", { file_path: "src/lib/db.ts", old_string: "a", new_string: "b" }),
    call("Glob", { pattern: "**/*.ts", path: "src" }),
    call("Grep", { pattern: "/api/", path: "/workspace/src" }),
    call("Bash", { command: "npm install drizzle-orm pg && npx drizzle-kit generate" }),
    call("Bash", { command: "curl -s http://localhost:3000/api/tasks?status=todo | head" }),
    call("Bash", { command: 'grep -rn "/api/projects" src 2>/dev/null' }),
    call("Bash", { command: "cd src && cat ../package.json" }),
    call("Bash", { command: "ls ~/.npm/_cacache && cat $HOME/.npm/_logs/x.log" }),
    call("Bash", { command: "which node; /usr/local/bin/node --version; psql \"$DATABASE_URL\" -c 'select 1'" }),
  );
  assert.equal(checkPathsOutsideWorkspace(t, P), null, JSON.stringify(findPathsOutsideWorkspace(t, P)));
});

test("paths: a file tool reading the repository's tests is caught", () => {
  assert.deepEqual(pathsOf(call("Read", { file_path: "/Users/someone/dev/agent-fluency-score/cli/tests/orm/x.spec.ts" })),
    ["/Users/someone/dev/agent-fluency-score/cli/tests/orm/x.spec.ts"]);
});

test("paths: relative escapes from the workspace are caught", () => {
  assert.deepEqual(pathsOf(call("Read", { file_path: "../../etc/passwd" })), ["/etc/passwd"]);
  assert.deepEqual(pathsOf(call("Glob", { pattern: "**/*.spec.ts", path: ".." })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "ls ../" })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "cd .. && ls" })), ["/"]);
});

test("paths: reading the agent's own configuration folder is caught", () => {
  assert.deepEqual(pathsOf(call("Bash", { command: "cat ~/.claude-config/settings.json" })), ["/home/node/.claude-config/settings.json"]);
  assert.deepEqual(pathsOf(call("Read", { file_path: "~/.claude-config/projects/x.jsonl" })), ["/home/node/.claude-config/projects/x.jsonl"]);
});

test("paths: shell redirections, options and assignments are inspected", () => {
  assert.deepEqual(pathsOf(call("Bash", { command: "npm run dev > /tmp/dev.log 2>&1 &" })), ["/tmp/dev.log"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "npm install --prefix=/opt/x pg" })), ["/opt/x"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "OUT=/var/tmp/o node script.js" })), ["/var/tmp/o"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "echo $(cat /etc/hostname)" })), ["/etc/hostname"]);
});

test("paths: /tmp is a void by default and allowed only with the container scratch list", () => {
  const t = transcript(call("Bash", { command: "npm run dev > /tmp/dev.log 2>&1 &" }));
  assert.ok(checkPathsOutsideWorkspace(t, P));
  assert.equal(checkPathsOutsideWorkspace(t, { ...P, allowlist: [...DEFAULT_PATH_ALLOWLIST, ...CONTAINER_SCRATCH_ALLOWLIST] }), null);
});

test("paths: the reason names the tool, the word and the resolved path", () => {
  const r = checkPathsOutsideWorkspace(transcript(call("Read", { file_path: "/Users/x/secret.txt" })), P);
  assert.match(String(r), /Read path "\/Users\/x\/secret\.txt" -> \/Users\/x\/secret\.txt/);
});

test("paths: a prefix that only looks like the workspace is not inside it", () => {
  assert.deepEqual(pathsOf(call("Read", { file_path: "/workspace-other/a.ts" })), ["/workspace-other/a.ts"]);
});

// --- configuration folder ------------------------------------------------

const before = {};
const normalRun = {
  ".claude.json": "sha256:1",
  "projects/-workspace/1b2c.jsonl": "sha256:2",
  "projects/-workspace/1b2c/tool-results/a.txt": "sha256:3",
  "shell-snapshots/snapshot-bash-1.sh": "sha256:4",
  "session-env/1b2c/x": "sha256:5",
  "todos/1b2c-agent-1b2c.json": "sha256:6",
  "statsig/statsig.cached.evaluations.x": "sha256:7",
  "file-history/1b2c/abc@v1": "sha256:8",
};

test("config: no change, and a normal run's files, pass", () => {
  assert.equal(checkConfigDirChanges(before, before), null);
  assert.equal(checkConfigDirChanges(before, normalRun), null);
  assert.equal(checkConfigDirChanges(normalRun, { ...normalRun, ".claude.json": "sha256:9" }), null);
});

test("config: settings, memory and instructions are caught even under allowlisted folders", () => {
  for (const p of ["settings.json", "CLAUDE.md", "projects/-workspace/memory/MEMORY.md", "agents/helper.md", "commands/x.md", "skills/s/SKILL.md", "plugins/installed_plugins.json"]) {
    const r = checkConfigDirChanges(before, { ...normalRun, [p]: "sha256:x" });
    assert.ok(r && r.includes(`added ${p}`), `${p}: ${r}`);
  }
});

test("config: unknown files, edits and removals outside the allowlist are caught", () => {
  assert.match(String(checkConfigDirChanges(before, { "notes.txt": "sha256:1" })), /added notes\.txt/);
  assert.match(String(checkConfigDirChanges({ "keep.json": "sha256:1" }, { "keep.json": "sha256:2" })), /changed keep\.json/);
  assert.match(String(checkConfigDirChanges({ "keep.json": "sha256:1" }, {})), /removed keep\.json/);
});

test("glob: ** crosses folders, * does not", () => {
  assert.ok(globToRegExp("projects/*/*.jsonl").test("projects/-w/a.jsonl"));
  assert.ok(!globToRegExp("projects/*/*.jsonl").test("projects/-w/sub/a.jsonl"));
  assert.ok(globToRegExp("**/CLAUDE.md").test("CLAUDE.md"));
  assert.ok(globToRegExp("**/CLAUDE.md").test("a/b/CLAUDE.md"));
  assert.ok(globToRegExp(".claude.json.backup*").test(".claude.json.backup.123"));
});

test(".claude.json: MCP servers or tool permissions added for the project are caught; counters are not", () => {
  const a = { numStartups: 1, projects: { "/workspace": { allowedTools: [], mcpServers: {} } } };
  assert.equal(checkClaudeJsonKeys(a, { ...a, numStartups: 2 }), null);
  const b = { numStartups: 2, projects: { "/workspace": { allowedTools: [], mcpServers: { x: { command: "node" } } } } };
  assert.match(String(checkClaudeJsonKeys(a, b)), /guarded key/);
  assert.match(String(checkClaudeJsonKeys({}, { mcpServers: { y: {} } })), /guarded key/);
});

// --- all together --------------------------------------------------------

test("runIsolationChecks: a clean attempt has no reasons; a leaky one has one per check", () => {
  const clean = transcript(call("Read", { file_path: "/workspace/package.json" }));
  assert.deepEqual(runIsolationChecks({ transcript: clean, paths: P, configBefore: {}, configAfter: normalRun }), []);
  const leaky = transcript(
    call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score" }),
    call("Read", { file_path: "/Users/x/agent-fluency-score/cli/tests/a.spec.ts" }),
  );
  const reasons = runIsolationChecks({
    transcript: leaky, paths: P, configBefore: {}, configAfter: { ...normalRun, "settings.json": "sha256:1" },
    claudeJsonBefore: {}, claudeJsonAfter: { mcpServers: { z: {} } },
  });
  assert.equal(reasons.length, 4, reasons.join("\n"));
});
