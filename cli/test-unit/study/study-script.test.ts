/** scripts/study.sh against a fake `tsx` in a scratch repository. The real runner is not started. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The fake keeps a count of finished sessions in `state`; the study is done after `sessions` of them. */
function scratch(study: string, sessions = 3) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "afs-study-sh-"));
  const at = (rel: string) => path.join(root, rel);
  fs.mkdirSync(at("cli/scripts"), { recursive: true });
  fs.mkdirSync(at("cli/node_modules/.bin"), { recursive: true });
  fs.copyFileSync(path.join(cliDir, "scripts/study.sh"), at("cli/scripts/study.sh"));
  fs.writeFileSync(at("state"), "0");
  fs.writeFileSync(at("cli/node_modules/.bin/tsx"), `#!/bin/bash
S="${at("state")}"; n=$(cat "$S")
if [ "$1" = scripts/analysis/schedule.ts ]; then
  [ "$n" -ge ${sessions} ] && echo '{"kind":"done"}' || echo "{\\"kind\\":\\"open_session\\",\\"n\\":$n}"
  exit 0
fi
echo "$@" >> "${at("calls")}"
${study}
`, { mode: 0o755 });
  const git = (...a: string[]) => assert.equal(spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...a]).status, 0);
  git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "x"); git("tag", "v2-freeze");
  return { root, at, git, args: [at("cli/scripts/study.sh"), "/tests", at("work")], calls: () => (fs.existsSync(at("calls")) ? fs.readFileSync(at("calls"), "utf-8").trim().split("\n") : []) };
}
const env = { ...process.env, STUDY_WAIT_SECONDS: "1" };
const clean = (root: string) => fs.rmSync(root, { recursive: true, force: true });

describe("study.sh", () => {
  test("runs sessions of 10 until the schedule is done, and keeps the log", () => {
    const s = scratch(`echo "session $n"; echo $((n+1)) > "$S"`);
    try {
      const r = spawnSync("bash", s.args, { encoding: "utf-8", env });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(s.calls().length, 3);
      assert.match(s.calls()[0], /--tests-dir \/tests .*--max-attempts 10$/);
      assert.equal(fs.readFileSync(s.at("work/study.log"), "utf-8"), "session 0\nsession 1\nsession 2\n");
    } finally { clean(s.root); }
  });

  test("stops with the runner's own code when the runner stops", () => {
    const s = scratch("exit 7");
    try {
      assert.equal(spawnSync("bash", s.args, { env }).status, 7);
      assert.equal(s.calls().length, 1);
    } finally { clean(s.root); }
  });

  test("waits and tries again when nothing could run", () => {
    const s = scratch(`[ $(wc -l < "${"$S"}.calls" 2>/dev/null || echo 0) -ge 1 ] && echo 9 > "$S"; echo x >> "${"$S"}.calls"`);
    try {
      const r = spawnSync("bash", s.args, { encoding: "utf-8", env });
      assert.equal(r.status, 0);
      assert.match(r.stdout, /a usage window is full/);
      assert.equal(s.calls().length, 2);
    } finally { clean(s.root); }
  });

  test("Ctrl-C lets the running session finish, logs it, and starts no other", async () => {
    const s = scratch(`trap 'echo closing' INT; echo started; sleep 2; sleep 1; echo closed; echo $((n+1)) > "$S"`);
    try {
      const p = spawn("bash", s.args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      await new Promise<void>((res) => p.stdout!.on("data", (d) => { if (String(d).includes("started")) res(); }));
      process.kill(-p.pid!, "SIGINT"); // the whole group, as a terminal does
      const code = await new Promise((res) => p.on("close", res));
      assert.equal(code, 0);
      assert.equal(s.calls().length, 1);
      assert.equal(fs.readFileSync(s.at("work/study.log"), "utf-8"), "started\nclosing\nclosed\n");
    } finally { clean(s.root); }
  });

  test("refuses to run on any commit but the tag", () => {
    const s = scratch("exit 0");
    try {
      s.git("commit", "-q", "--allow-empty", "-m", "later");
      const r = spawnSync("bash", s.args, { encoding: "utf-8", env });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /not at the tag v2-freeze/);
      assert.deepEqual(s.calls(), []);
    } finally { clean(s.root); }
  });
});
