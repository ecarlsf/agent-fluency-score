/**
 * Run as its own process by signals.test.ts: the runner with real signals and a real, harmless child process in
 * place of the attempt. The child writes its record's marker after a delay; if it is killed, it writes nothing.
 * argv: <study options as JSON> <child delay in ms>
 */
import fs from "node:fs";
import path from "node:path";
import { runStudy } from "../../src/study/runner.js";
import { spawnAttempt } from "../../src/study/system.js";
import { fake, fakeRecord } from "./fakes.js";

const options = JSON.parse(process.argv[2]);
const marker = path.join(path.dirname(options.runsRoot), "child-finished");
const f = fake();
let n = 0;
process.exitCode = await runStudy({ ...options, repeatMs: 100 }, {
  ...f.deps,
  log: (l) => console.log(l),
  signals: process,
  attempt: (args) => {
    // Only the first attempt is slow.
    const delay = n++ === 0 ? Number(process.argv[3]) : 0;
    const child = spawnAttempt(process.execPath, ["-e", `console.log("child started"); setTimeout(() => require("fs").appendFileSync(${JSON.stringify(marker)}, "x"), ${delay})`]);
    return { ...child, done: child.done.then((code) => { if (code === 0) fakeRecord(args); return code; }) };
  },
});
