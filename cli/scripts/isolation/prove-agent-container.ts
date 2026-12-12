/**
 * Proof that the container commands from src/isolation/container.ts work,
 * with no agent: start the attempt container exactly as the harness would,
 * confirm the configuration folder is empty and names are neutral, install
 * the starter's packages with all capabilities dropped, stop the agent's
 * processes, run the "build" verification step in an app container, copy the
 * configuration folder out, remove escaping symlinks, move the workspace to
 * saved/, run the pre-flight checks, and clean up.
 *   npx tsx scripts/isolation/prove-agent-container.ts
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import {
  attemptPaths, assertOutsideRepo, containerName, copyConfigOutCommand, listConfigCommand, moveWorkspaceToSaved,
  removeContainerCommand, removeEscapingSymlinks, snapshotDirectory, startAgentContainer, stopAgentProcesses,
  verificationCommand, preflight, type Command,
} from "../../src/isolation/index.js";

const repoRoot = resolve(import.meta.dirname, "../../..");
const studyRoot = mkdtempSync(join(tmpdir(), "afs_iso_study."));
assertOutsideRepo(studyRoot, repoRoot);
const id = "b1-drizzle-t3-r2-proof" + process.pid;
const p = attemptPaths(studyRoot, id);
const run = (c: Command) => { const r = spawnSync(c.command, c.args, { encoding: "utf8" }); return { code: r.status, out: (r.stdout + r.stderr).trim() }; };
const sh = (...args: string[]) => run({ command: "docker", args }).out;
const name = containerName(id, "agent");
try {
  cpSync(join(repoRoot, "orm-starter-app"), p.workspace, { recursive: true, filter: (s) => !/node_modules|\.next/.test(s) });
  const start = startAgentContainer({ attemptId: id, workspaceHostPath: p.workspace });
  console.log("$ docker " + start.args.join(" "));
  console.log("start:", run(start).code === 0 ? "ok" : "FAILED");
  console.log("config folder at start (expect nothing):", JSON.stringify(run(listConfigCommand(id)).out));
  console.log("mounts:", sh("inspect", "-f", "{{range .Mounts}}{{.Type}} -> {{.Destination}}; {{end}}", name));
  console.log("capabilities:", sh("exec", name, "grep", "CapEff", "/proc/self/status"));
  console.log("names seen inside: hostname =", sh("exec", name, "hostname"), "| TZ =", sh("exec", name, "printenv", "TZ"),
    "| reverse DNS of own address =", JSON.stringify(sh("exec", name, "sh", "-c", "getent hosts $(hostname -i | cut -d' ' -f1) || true")),
    "| db resolves:", sh("exec", name, "getent", "hosts", "db").split(/\s+/)[0]);
  console.log("repo or tests visible:", sh("exec", name, "bash", "-c", "ls /Users 2>&1; find / -xdev -name '*.spec.ts' -not -path '*/node_modules/*' 2>/dev/null | head -3; echo done"));
  const ci = run({ command: "docker", args: ["exec", name, "npm", "ci", "--no-audit", "--no-fund", "--silent"] });
  console.log("npm ci in the workspace (all capabilities dropped):", ci.code === 0 ? "ok" : "FAILED " + ci.out.slice(-300));
  sh("exec", "-d", name, "sh", "-c", "sleep 1000 & node -e 'setInterval(()=>{},1000)'");
  const before = sh("exec", name, "sh", "-c", "ps -e -o pid=,comm= | wc -l");
  const stop = run(stopAgentProcesses(id));
  const after = sh("exec", name, "ps", "-e", "-o", "pid=,comm=");
  console.log(`stopAgentProcesses: exit ${stop.code}; processes before ${before.trim()}, after:`, JSON.stringify(after.split("\n").map((l) => l.trim())));
  const build = run(verificationCommand({ attemptId: id, workspaceHostPath: p.workspace, step: "build", databaseUrl: "postgresql://unused@db:5432/none" }));
  console.log("verification step build in an app container:", build.code === 0 ? "ok" : "FAILED", "|", build.out.split("\n").filter((l) => /Compiled|Generating static|Route \(app\)/.test(l)).join(" | "));
  sh("exec", name, "bash", "-c", "mkdir -p $CLAUDE_CONFIG_DIR/projects/-workspace && echo '{}' > $CLAUDE_CONFIG_DIR/projects/-workspace/s.jsonl");
  sh("exec", name, "ln", "-s", "/etc/passwd", "/workspace/escape-link");
  mkdirSync(p.savedConfig, { recursive: true });
  console.log("copy config out:", run(copyConfigOutCommand(id, p.savedConfig)).code === 0 ? "ok" : "FAILED", JSON.stringify(Object.keys(snapshotDirectory(p.savedConfig))));
} finally {
  run(removeContainerCommand(id, "agent"));
}
symlinkSync("../../../../..", join(p.workspace, "up-link"));
console.log("removeEscapingSymlinks:", JSON.stringify(removeEscapingSymlinks(p.workspace).filter((r) => !r.path.startsWith("node_modules"))),
  "| node_modules/.bin links kept:", readdirSync(join(p.workspace, "node_modules/.bin")).length > 0);
moveWorkspaceToSaved(p);
console.log("saved/:", readdirSync(p.savedRoot).join(", "), "| attempts/<id>/ now:", readdirSync(join(studyRoot, "attempts", id)).join(", ") || "(empty)");
rmSync(studyRoot, { recursive: true, force: true });

const pw = readFileSync(`${homedir()}/.config/afs-iso/pg-admin-password`, "utf8").trim();
const problems = await preflight({ adminUrl: `postgresql://postgres:${pw}@127.0.0.1:55432/postgres` });
console.log("preflight problems (host server not yet closed by the owner, so expected here):");
for (const pr of problems) console.log("  - " + pr);
