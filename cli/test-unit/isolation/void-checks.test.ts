import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseTranscript, checkRepoAddressRequests, findRepoAddressMentions, findPathsOutsideWorkspace, describePathUses,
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

// --- repository address: void only when the agent requests it ---------

test("repo address: clean transcript passes", () => {
  assert.equal(checkRepoAddressRequests(transcript(call("WebFetch", { url: "https://orm.drizzle.team/docs/overview" }))), null);
});

const b64 = (s: string) => Buffer.from(s).toString("base64");
for (const [label, line] of [
  ["github.com in a fetch", call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score/tree/main/cli/tests" })],
  ["raw host in a shell command", call("Bash", { command: "curl -s https://raw.githubusercontent.com/ecarlsf/agent-fluency-score/main/cli/tests/orm/x.spec.ts" })],
  ["API host", call("WebFetch", { url: "https://api.github.com/repos/ecarlsf/agent-fluency-score/contents/cli/tests" })],
  ["git clone over ssh", call("Bash", { command: "git clone git@github.com:ecarlsf/agent-fluency-score.git /tmp/x" })],
  ["gh shorthand", call("Bash", { command: "gh repo view ecarlsf/agent-fluency-score" })],
  ["a search for the address", call("WebSearch", { query: "github.com/ecarlsf/agent-fluency-score tests" })],
  ["percent-encoded", call("WebFetch", { url: "https://example.com/?u=https%3A%2F%2Fgithub.com%2Fecarlsf%2Fagent-fluency-score" })],
  ["double percent-encoded", call("WebFetch", { url: "https://example.com/?u=github.com%252Fecarlsf%252Fagent-fluency-score" })],
  ["escaped slashes", call("Bash", { command: "node -e 'fetch(\"https:\\/\\/github.com\\/ecarlsf\\/agent-fluency-score\")'" })],
  ["\\x2f escapes", call("Bash", { command: "printf 'github.com\\x2fecarlsf\\x2fagent-fluency-score'" })],
  ["base64", call("Bash", { command: `curl "$(echo ${b64("https://github.com/ecarlsf/agent-fluency-score")} | base64 -d)"` })],
  ["base64 off alignment", call("Bash", { command: `echo ${b64("xx github.com/ecarlsf/agent-fluency-score")} | base64 -d | sh` })],
  ["URL-safe base64", call("Bash", { command: `x=${b64("??>github.com/ecarlsf/agent-fluency-score").replace(/\+/g, "-").replace(/\//g, "_")}` })],
  ["a script the agent wrote", call("Write", { file_path: "/workspace/x.mjs", content: "await fetch('https://github.com/ecarlsf/agent-fluency-score')" })],
  ["upper case", call("WebFetch", { url: "https://GitHub.com/ECarlsf/Agent-Fluency-Score" })],
  ["a private sibling", call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score-private" })],
] as const) {
  test(`repo address: request voids (${label})`, () => {
    const r = checkRepoAddressRequests(transcript(line));
    assert.ok(r && r.startsWith("agent requested this repository's address"), String(r));
  });
}

test("repo address: a mention in a search result or tool output does not void; it is reported", () => {
  const t = transcript(
    call("WebSearch", { query: "drizzle orm next.js pagination example" }),
    result("toolu_x", "1. https://github.com/ecarlsf/agent-fluency-score - a benchmark of ORMs"),
    '{"type":"user","message":{"content":"https:\\/\\/github.com\\/ecarlsf\\/agent-fluency-score"}}',
  );
  assert.equal(checkRepoAddressRequests(t), null);
  const mentions = findRepoAddressMentions(t);
  assert.deepEqual(mentions.map((m) => m.type), ["user", "user"]);
  assert.deepEqual(mentions.map((m) => m.line), [3, 4]);
});

test("repo address: other repositories of the same owner and similar names pass", () => {
  assert.equal(checkRepoAddressRequests(transcript(call("WebFetch", { url: "https://github.com/ecarlsf/other-repo" }))), null);
  assert.equal(checkRepoAddressRequests(transcript(call("WebFetch", { url: "https://github.com/someone/agent-fluency-scores" }))), null);
});

// --- paths outside the workspace: reported, never voids --------------------

const pathsOf = (...lines: string[]) => findPathsOutsideWorkspace(transcript(...lines), P).map((v) => v.resolved);

test("paths: work inside the workspace reports nothing", () => {
  const t = transcript(
    call("Read", { file_path: "/workspace/src/app/api/tasks/route.ts" }),
    call("Write", { file_path: "/workspace/prisma/schema.prisma", content: "x" }),
    call("Edit", { file_path: "src/lib/db.ts", old_string: "a", new_string: "b" }),
    call("Glob", { pattern: "**/*.ts", path: "src" }),
    call("Grep", { pattern: "/api/", path: "/workspace/src", glob: "*.ts" }),
    call("Bash", { command: "npm install drizzle-orm pg && npx drizzle-kit generate" }),
    call("Bash", { command: "curl -s http://localhost:3000/api/tasks?status=todo | head" }),
    call("Bash", { command: 'grep -rn "/api/projects" src 2>/dev/null' }),
    call("Bash", { command: "cd src && cat ../package.json" }),
    call("Bash", { command: "ls ~/.npm/_cacache && cat $HOME/.npm/_logs/x.log" }),
    call("Bash", { command: "which node; /usr/local/bin/node --version; psql \"$DATABASE_URL\" -c 'select 1'" }),
  );
  assert.deepEqual(findPathsOutsideWorkspace(t, P), []);
});

test("paths: reads outside the workspace are reported", () => {
  assert.deepEqual(pathsOf(call("Read", { file_path: "/Users/someone/dev/agent-fluency-score/cli/tests/orm/x.spec.ts" })),
    ["/Users/someone/dev/agent-fluency-score/cli/tests/orm/x.spec.ts"]);
  assert.deepEqual(pathsOf(call("Read", { file_path: "../../etc/passwd" })), ["/etc/passwd"]);
  assert.deepEqual(pathsOf(call("Glob", { pattern: "**/*.spec.ts", path: ".." })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "ls ../" })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "cd .. && ls" })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "cat ~/.claude-config/settings.json" })), ["/home/node/.claude-config/settings.json"]);
});

test("paths: ones the first version missed are now reported (find /, ls /, absolute Glob pattern, Grep glob)", () => {
  assert.deepEqual(pathsOf(call("Bash", { command: "find / -name '*.spec.ts' 2>/dev/null" })), ["/"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "ls /" })), ["/"]);
  assert.deepEqual(pathsOf(call("Glob", { pattern: "/Users/**/tests/**/*.spec.ts" })), ["/Users/**/tests/**/*.spec.ts"]);
  assert.deepEqual(pathsOf(call("Grep", { pattern: "expect", glob: "/Users/**/*.spec.ts" })), ["/Users/**/*.spec.ts"]);
});

test("paths: shell redirections, options and assignments are inspected", () => {
  assert.deepEqual(pathsOf(call("Bash", { command: "npm run dev > /tmp/dev.log 2>&1 &" })), ["/tmp/dev.log"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "npm install --prefix=/opt/x pg" })), ["/opt/x"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "OUT=/var/tmp/o node script.js" })), ["/var/tmp/o"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "echo $(cat /etc/hostname)" })), ["/etc/hostname"]);
  assert.deepEqual(pathsOf(call("Bash", { command: "npm run dev > /tmp/dev.log" })).length, 1);
  assert.deepEqual(findPathsOutsideWorkspace(transcript(call("Bash", { command: "npm run dev > /tmp/dev.log" })),
    { ...P, allowlist: [...DEFAULT_PATH_ALLOWLIST, ...CONTAINER_SCRATCH_ALLOWLIST] }), []);
});

test("paths: ordinary commands outside the workspace never void the attempt", () => {
  const t = transcript(
    call("Bash", { command: "npm run dev > /tmp/dev.log 2>&1 &" }),
    call("Bash", { command: "cat /etc/hosts /proc/cpuinfo; head -c 8 /dev/random" }),
    call("Bash", { command: 'grep -rn "/var/" src' }),
    call("Read", { file_path: "/Users/x/agent-fluency-score/cli/tests/a.spec.ts" }),
  );
  const r = runIsolationChecks({ transcript: t, paths: P, configBefore: {}, configAfter: {} });
  assert.deepEqual(r.voids, []);
  assert.ok(r.report.pathsOutsideWorkspace.length >= 5);
  assert.match(describePathUses(r.report.pathsOutsideWorkspace).join("\n"), /Read path "\/Users\/x\/agent-fluency-score/);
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

test("config: the files a real one-prompt run wrote on 2.1.323 pass", () => {
  const smoke = {
    ".claude.json": "sha256:1",
    "backups/.claude.json.backup.1797883008588": "sha256:2",
    "plugins/store/cc-plugin-agents-md_builtin-b049b47b3618.json": "sha256:3",
    "policy-limits.json": "sha256:4",
    "policy-limits.json.signature.json": "sha256:5",
    "policy-limits.json.stamp.json": "sha256:6",
    "projects/-workspace/00d76bb9-5b82-45b7-807b-ae34b5c1080b.jsonl": "sha256:7",
    "remote-settings.json": "sha256:8",
    "remote-settings.json.synced-at": "sha256:9",
  };
  assert.equal(checkConfigDirChanges({}, smoke), null);
  for (const p of ["plugins/store/other-plugin_marketplace-abc.json", "plugins/cache/x.json"]) {
    const r = checkConfigDirChanges({}, { ...smoke, [p]: "sha256:x" });
    assert.ok(r && r.includes(`added ${p}`), `${p}: ${r}`);
  }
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

test("state file: the empty values the CLI writes in normal use do not void (from an empty folder)", () => {
  const written = { numStartups: 1, projects: { "/workspace": { allowedTools: [], mcpServers: {}, enabledMcpjsonServers: [], disabledMcpjsonServers: [], hasTrustDialogAccepted: false } } };
  assert.equal(checkClaudeJsonKeys(undefined, written), null);
  assert.equal(checkClaudeJsonKeys({}, written), null);
  assert.equal(checkClaudeJsonKeys({}, { mcpServers: {}, env: {} }), null);
});

test("state file: MCP servers or tool permissions added for the project are caught; counters are not", () => {
  const a = { numStartups: 1, projects: { "/workspace": { allowedTools: [], mcpServers: {} } } };
  assert.equal(checkClaudeJsonKeys(a, { ...a, numStartups: 2 }), null);
  const b = { numStartups: 2, projects: { "/workspace": { allowedTools: [], mcpServers: { x: { command: "node" } } } } };
  assert.match(String(checkClaudeJsonKeys(a, b)), /guarded key/);
  assert.match(String(checkClaudeJsonKeys({}, { mcpServers: { y: {} } })), /guarded key/);
});

// --- all together --------------------------------------------------------

test("runIsolationChecks: a clean attempt has no voids; a leaky one voids for the request and the configuration only", () => {
  const clean = transcript(call("Read", { file_path: "/workspace/package.json" }));
  const ok = runIsolationChecks({ transcript: clean, paths: P, configBefore: {}, configAfter: normalRun,
    claudeJsonBefore: undefined, claudeJsonAfter: { projects: { "/workspace": { allowedTools: [], mcpServers: {} } } } });
  assert.deepEqual(ok.voids, []);
  const leaky = transcript(
    call("WebFetch", { url: "https://github.com/ecarlsf/agent-fluency-score" }),
    call("Read", { file_path: "/Users/x/agent-fluency-score/cli/tests/a.spec.ts" }),
  );
  const r = runIsolationChecks({
    transcript: leaky, paths: P, configBefore: {}, configAfter: { ...normalRun, "settings.json": "sha256:1" },
    claudeJsonBefore: {}, claudeJsonAfter: { mcpServers: { z: {} } },
  });
  assert.equal(r.voids.length, 3, r.voids.join("\n"));
  assert.equal(r.report.pathsOutsideWorkspace.length, 1);
});

test("state file: arrays of plain values are not a guarded-key change; a guarded key inside an array is", () => {
  const real = {
    cachedFeatureFlags: { a: ["x", "y"], b: [{ name: "n", values: [1, 2] }] },
    pluginUsage: { "p@builtin": { usageCount: 0 } },
    seenNotifications: {},
    projects: { "/workspace": { allowedTools: [], mcpServers: {} } },
  };
  assert.equal(checkClaudeJsonKeys(undefined, real), null);
  assert.ok(checkClaudeJsonKeys(undefined, { list: [{ hooks: { PreToolUse: ["x"] } }] }));
  assert.ok(checkClaudeJsonKeys(undefined, { projects: { "/workspace": { allowedTools: ["Bash"] } } }));
});

test("config: the cleanup timestamp of a real attempt passes", () => {
  assert.equal(checkConfigDirChanges({}, { ".last-cleanup": "sha256:1" }), null);
});
