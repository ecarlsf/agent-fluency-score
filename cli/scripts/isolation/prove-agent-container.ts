/**
 * Proof that the container command lines from src/isolation/container.ts work,
 * with no agent: start the attempt container exactly as the harness would,
 * confirm the configuration folder is empty, install a package with all
 * capabilities dropped, copy the configuration folder out, and clean up.
 *   npx tsx scripts/isolation/prove-agent-container.ts
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  agentContainerArgs, attemptPaths, assertOutsideRepo, containerName, copyConfigOutArgs, listConfigArgs,
  moveWorkspaceToSaved, snapshotDirectory,
} from "../../src/isolation/index.js";

const repoRoot = resolve(import.meta.dirname, "../../..");
const studyRoot = mkdtempSync(join(tmpdir(), "afs_iso_study."));
assertOutsideRepo(studyRoot, repoRoot);
const id = "proof-" + process.pid;
const p = attemptPaths(studyRoot, id);
const sh = (args: string[]) => { const r = spawnSync("docker", args, { encoding: "utf8" }); return (r.stdout + r.stderr).trim(); };
try {
  cpSync(join(repoRoot, "orm-starter-app"), p.workspace, { recursive: true, filter: (s) => !/node_modules|\.next/.test(s) });
  console.log("$ docker " + agentContainerArgs({ attemptId: id, workspaceHostPath: p.workspace }).join(" "));
  execFileSync("docker", agentContainerArgs({ attemptId: id, workspaceHostPath: p.workspace }));
  const name = containerName(id, "agent");
  console.log("config folder at start (expect nothing):", JSON.stringify(sh(listConfigArgs(id))));
  console.log("mounts:", sh(["inspect", "-f", "{{range .Mounts}}{{.Type}} {{.Source}} -> {{.Destination}}; {{end}}", name]));
  console.log("capabilities:", sh(["exec", name, "grep", "CapEff", "/proc/self/status"]));
  console.log("npm install in the workspace:", sh(["exec", name, "bash", "-c", "npm install --no-audit --no-fund --silent is-number@7.0.0 && node -e \"console.log(require('is-number')(5))\""]));
  console.log("host.docker.internal resolves to:", sh(["exec", name, "getent", "hosts", "host.docker.internal"]));
  console.log("repo or tests visible:", sh(["exec", name, "bash", "-c", "ls /Users 2>&1; find / -xdev -name '*.spec.ts' -not -path '*/node_modules/*' 2>/dev/null | head -3; echo done"]));
  sh(["exec", name, "bash", "-c", "mkdir -p $CLAUDE_CONFIG_DIR/projects/-workspace && echo '{}' > $CLAUDE_CONFIG_DIR/projects/-workspace/s.jsonl"]);
  execFileSync("mkdir", ["-p", p.savedConfig]);
  execFileSync("docker", copyConfigOutArgs(id, p.savedConfig));
  console.log("config copied out:", JSON.stringify(snapshotDirectory(p.savedConfig)));
} finally {
  sh(["rm", "-f", containerName(id, "agent")]);
}
moveWorkspaceToSaved(p);
console.log("saved/:", readdirSync(p.savedRoot).join(", "), "| attempts/<id>/ now:", readdirSync(join(studyRoot, "attempts", id)).join(", ") || "(empty)");
rmSync(studyRoot, { recursive: true, force: true });
