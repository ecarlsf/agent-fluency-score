/** Ctrl-C: the terminal sends SIGINT to the runner's whole process group, and the attempt must not get it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_FILE } from "../../src/study/lock.js";
import { scratch } from "./fakes.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Starts the runner in its own group and presses Ctrl-C `presses` times once the first child is running. */
async function run(presses: number, childMs: number) {
  const o = scratch();
  const runner = spawn(process.execPath, ["--import", "tsx", path.join(here, "signal-runner.ts"), JSON.stringify(o), String(childMs)],
    { cwd: path.join(here, "../.."), detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let pressed = false;
  const onData = (d: Buffer) => {
    output += d;
    if (pressed || !output.includes("child started")) return;
    pressed = true;
    for (let i = 0; i < presses; i++) setTimeout(() => process.kill(-runner.pid!, "SIGINT"), i * 400);
  };
  runner.stdout.on("data", onData);
  runner.stderr.on("data", onData);
  const code = await new Promise<number | null>((resolve) => runner.on("close", resolve));
  const marker = path.join(path.dirname(o.runsRoot), "child-finished");
  const finished = fs.existsSync(marker) ? fs.readFileSync(marker, "utf-8").length : 0;
  const sentinels = fs.existsSync(path.join(o.runsRoot, "orm/drizzle/task1")) ? fs.readdirSync(path.join(o.runsRoot, "orm/drizzle/task1")).sort() : [];
  assert.ok(!fs.existsSync(path.join(o.runsRoot, LOCK_FILE)), output);
  return { code, output, finished, sentinels };
}

test("the first Ctrl-C lets the running attempt finish, then closes the session", { timeout: 30_000 }, async () => {
  const r = await run(1, 1500);
  assert.equal(r.code, 0, r.output);
  assert.equal(r.finished, 2, r.output); // the attempt under way and the closing sentinel
  assert.deepEqual(r.sentinels, ["rep1001", "rep1002"]);
  assert.match(r.output, /Session ended: interrupted/);
});

test("the second Ctrl-C kills the running attempt, with no closing sentinel", { timeout: 30_000 }, async () => {
  const r = await run(2, 20_000);
  assert.equal(r.code, 130, r.output);
  assert.equal(r.finished, 0, r.output);
  assert.deepEqual(r.sentinels, []);
});
