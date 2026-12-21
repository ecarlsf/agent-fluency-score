import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeSchedule } from "../../src/analysis/schedule.js";
import { judgeRuns, slotStates } from "../../src/analysis/study.js";
import { containerName } from "../../src/isolation/container.js";
import { LOCK_FILE, takeLock } from "../../src/study/lock.js";
import { runStudy } from "../../src/study/runner.js";
import { argValue, BASE_MS, fake, fakeRecord, scratch } from "./fakes.js";

const schedule = makeSchedule(1);
const key = (n: number) => { const s = schedule.slots[n - 1]; return `${s.tool}/task${s.task}/rep${s.rep}`; };
const sentinel = (k: number) => `drizzle/task1/rep${1000 + k}`;
const out = (f: { lines: string[] }) => f.lines.join("\n");
const validSlots = (runsRoot: string) => slotStates(schedule, judgeRuns(runsRoot)).slots.filter((s) => s.state === "valid").length;
/** A void that does not stop the study: six minutes with no event. */
const silent = { silence: { invocation: 1, ms: 6 * 60_000 } };

test("runs the full schedule, re-runs a void in the middle, and closes the session", async () => {
  const o = scratch();
  const f = fake({ attempt: (args, n) => fakeRecord(args, n === 40 ? silent : {}) });
  assert.equal(await runStudy(o, f.deps), 0, out(f));
  // attempt 1 is the opening sentinel, so attempt 40 is slot 39
  assert.deepEqual(f.ran, [
    sentinel(1),
    ...schedule.slots.slice(0, 39).map((_, i) => key(i + 1)),
    key(39),
    ...schedule.slots.slice(39).map((_, i) => key(i + 40)),
    sentinel(2),
  ]);
  assert.equal(validSlots(o.runsRoot), 100);
  assert.match(out(f), /slot 39 \| .* \| void \(passed_unaided\) \| \$1\.00 \| \d+\.\d min \| void reasons: silence .* \| 38\/100 slots done/);
  assert.match(out(f), /sentinel 2 \| drizzle \| task 1 \| pass .* void reasons: none \| 100\/100 slots done/);
  assert.ok(!fs.existsSync(path.join(o.runsRoot, LOCK_FILE)));
});

test("passes the pinned settings to the attempt command", async () => {
  const o = scratch({ maxAttempts: 1 });
  let seen: string[] = [];
  const f = fake({ attempt: (args) => { seen = args; fakeRecord(args); } });
  await runStudy(o, f.deps);
  for (const [flag, value] of [["--model", "claude-opus-5-5"], ["--effort", "high"], ["--max-responses", "92"], ["--wall-clock-minutes", "45"]]) {
    assert.equal(argValue(seen, flag), value);
  }
});

describe("ending the session cleanly", () => {
  test("--max-attempts counts scheduled slots, not sentinels", async () => {
    const o = scratch({ maxAttempts: 2 });
    const f = fake();
    assert.equal(await runStudy(o, f.deps), 0);
    assert.deepEqual(f.ran, [sentinel(1), key(1), key(2), sentinel(2)]);
    // and the next run opens a new session
    const g = fake();
    assert.equal(await runStudy(o, g.deps), 0);
    assert.deepEqual(g.ran, [sentinel(3), key(3), key(4), sentinel(4)]);
  });

  test("--max-hours", async () => {
    let now = BASE_MS;
    const o = scratch({ maxHours: 2 });
    const f = fake({ now: () => now, attempt: (args) => { now += 3_600_000; fakeRecord(args); } });
    assert.equal(await runStudy(o, f.deps), 0);
    assert.deepEqual(f.ran, [sentinel(1), key(1), sentinel(2)]);
  });

  /** A passing attempt whose transcript ends with a rate_limit_event. */
  function withUsage(args: string[], utilization: number, resetsAt = BASE_MS / 1000 + 86_400) {
    fakeRecord(args);
    const dir = path.join(argValue(args, "--runs-root"), "orm", argValue(args, "-t"), `task${argValue(args, "--task")}`, `rep${argValue(args, "--rep")}`);
    const event = { type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day: { utilization, resetsAt, status: "allowed" } } } };
    const file = path.join(dir, "transcript-inv1.jsonl");
    const lines = fs.readFileSync(file, "utf-8").trimEnd().split("\n");
    lines.splice(-1, 0, JSON.stringify({ t: JSON.parse(lines.at(-1)!).t, event }));
    fs.writeFileSync(file, lines.join("\n") + "\n");
  }

  test("a usage window at 0.90 closes the session, and no new one opens until it resets", async () => {
    const o = scratch();
    const f = fake({ attempt: (args, n) => (n === 3 ? withUsage(args, 0.9) : withUsage(args, 0.89)) });
    assert.equal(await runStudy(o, f.deps), 0);
    assert.deepEqual(f.ran, [sentinel(1), key(1), key(2), sentinel(2)]);
    assert.match(out(f), /seven_day usage window is at 0\.9/);

    // here the latest attempt on record is one that reported a full window
    const full = scratch({ maxAttempts: 1 });
    await runStudy(full, fake({ attempt: (args) => withUsage(args, 0.95) }).deps);
    const g = fake();
    assert.equal(await runStudy(full, g.deps), 0);
    assert.deepEqual(g.ran, []);
    const later = fake({ now: () => BASE_MS + 2 * 86_400_000 });
    await runStudy({ ...full, maxAttempts: 1 }, later.deps);
    assert.equal(later.ran.length, 3);
  });
});

describe("stopping without a closing sentinel", () => {
  async function stopsAt(attempt: (args: string[], n: number) => number | void, expected: string[], message: RegExp) {
    const o = scratch();
    const f = fake({ attempt });
    assert.equal(await runStudy(o, f.deps), 1, out(f));
    assert.deepEqual(f.ran, expected);
    assert.match(out(f), message);
    assert.match(out(f), /No closing sentinel was run/);
    assert.ok(!fs.existsSync(path.join(o.runsRoot, LOCK_FILE)));
  }

  test("a service error", () => stopsAt(
    (args, n) => fakeRecord(args, n === 3 ? { errorResult: { invocation: 1, text: "Claude usage limit reached" }, passAt: null } : {}),
    [sentinel(1), key(1), key(2)], /STOPPED: a rate-limit or service error/,
  ));

  test("a harness error", () => stopsAt(
    (args, n) => { fakeRecord(args, n === 2 ? { harnessError: true } : {}); return n === 2 ? 2 : 0; },
    [sentinel(1), key(1)], /STOPPED: a harness error: Error: could not reset the database/,
  ));

  test("a failed pre-flight", () => stopsAt(
    (args) => {
      fakeRecord(args, { passAt: null }, (r) => {
        r.isolation.preflightOk = false;
        r.harnessError = "Isolation pre-flight failed:\n- host PostgreSQL answers";
        r.outcome.harnessError = true;
      });
      return 2;
    },
    [sentinel(1)], /STOPPED: a harness error: Isolation pre-flight failed/,
  ));

  test("two voids in a row", () => stopsAt(
    (args, n) => fakeRecord(args, n >= 3 ? silent : {}),
    [sentinel(1), key(1), key(2), key(2)], /two attempts in a row were void/,
  ));

  test("an attempt command that writes no record", () => stopsAt(
    () => 1, [sentinel(1)], /wrote no record \(exit code 1\)/,
  ));
});

describe("resume after a kill", () => {
  const id = "0a1b2c3d4e";
  /** A study stopped in slot 2: opening sentinel and slot 1 done, slot 2 still "running". */
  async function killed() {
    const o = scratch({ maxAttempts: 1 });
    const f = fake({
      attempt: (args, n) => {
        if (n < 3) return void fakeRecord(args);
        fakeRecord(args, { status: "running", passAt: null, costs: [null] }, (r) => { r.workspace.neutralId = id; });
        return null;
      },
    });
    delete o.maxAttempts;
    assert.equal(await runStudy(o, f.deps), 1);
    return o;
  }

  test("runs the interrupted slot again in the same session and removes only its containers", async () => {
    const o = await killed();
    const containers: Record<string, string> = {
      db: "/appdb\t/x/pg-admin-password",
      agent: `/${containerName(id, "agent")}\t/w/attempts/${id}/workspace`,
      build: `/random_name\t/w/attempts/${id}/workspace`,
      other: `/${containerName("ffffffffff", "agent")}\t/w/attempts/ffffffffff/workspace`,
    };
    const f = fake({
      docker: (args) => {
        if (args[0] === "ps" && args.includes("-aq")) return Object.keys(containers).join("\n") + "\n";
        if (args[0] === "ps") return "appdb\nsomeone-elses\n";
        if (args[0] === "inspect") return containers[args.at(-1)!] + "\n";
        delete containers[args.at(-1)!];
        return "ok";
      },
    });
    assert.equal(await runStudy({ ...o, maxAttempts: 1 }, f.deps), 0, out(f));
    assert.deepEqual(f.ran, [key(2), sentinel(2)]);
    assert.deepEqual(f.dockerCalls.filter((c) => c[0] === "rm").map((c) => c.at(-1)), ["agent", "build"]);
    assert.ok(f.dockerCalls.some((c) => c.includes("label=afs.iso=1")));
    assert.match(out(f), /warning: other containers are running: someone-elses/);
  });
});

describe("refusals", () => {
  const cases: [string, Parameters<typeof fake>[0], RegExp][] = [
    ["uncommitted changes", { gitChanges: " M cli/src/index.ts" }, /uncommitted changes/],
    ["no token", { env: {} }, /CLAUDE_CODE_OAUTH_TOKEN is not set/],
  ];
  for (const [name, options, message] of cases) {
    test(name, async () => {
      const f = fake(options);
      assert.equal(await runStudy(scratch(), f.deps), 1);
      assert.match(out(f), message);
      assert.deepEqual(f.ran, []);
    });
  }

  test("an unsound schedule", async () => {
    const o = scratch();
    fs.writeFileSync(o.schedule, JSON.stringify({ ...schedule, slots: schedule.slots.slice(1) }));
    const f = fake();
    assert.equal(await runStudy(o, f.deps), 1);
    assert.match(out(f), /expected 100 slots/);
    assert.deepEqual(f.ran, []);
  });

  test("a work root inside the repository", async () => {
    const o = scratch();
    const f = fake();
    assert.equal(await runStudy({ ...o, workRoot: path.join(o.repoRoot, "w") }, f.deps), 1);
    assert.match(out(f), /must be outside the repository/);
  });
});

describe("the lock", () => {
  const dead = 2 ** 22 + 12345; // above the largest pid of macOS and of a default Linux
  const write = (runsRoot: string, body: object) => {
    fs.mkdirSync(runsRoot, { recursive: true });
    fs.writeFileSync(path.join(runsRoot, LOCK_FILE), JSON.stringify(body));
  };

  test("a live runner holds it, and it is left in place", async () => {
    const o = scratch();
    write(o.runsRoot, { pid: process.pid });
    const f = fake();
    assert.equal(await runStudy(o, f.deps), 1);
    assert.match(out(f), /another study runner/);
    assert.deepEqual(f.ran, []);
    assert.ok(fs.existsSync(path.join(o.runsRoot, LOCK_FILE)));
  });

  test("an attempt that outlived its runner holds it", () => {
    const o = scratch();
    write(o.runsRoot, { pid: dead, child: process.pid });
    assert.throws(() => takeLock(o.runsRoot), /an attempt left running/);
  });

  test("a dead pid's lock is taken over", async () => {
    const o = scratch({ maxAttempts: 1 });
    write(o.runsRoot, { pid: dead });
    const f = fake();
    assert.equal(await runStudy(o, f.deps), 0);
    assert.equal(f.ran.length, 3);
  });
});

describe("--dry-run", () => {
  test("prints the next attempt and its command, and runs and writes nothing", async () => {
    const o = scratch({ dryRun: true });
    const f = fake({ env: {} });
    assert.equal(await runStudy(o, f.deps), 0);
    assert.match(out(f), /A real run would refuse: CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(out(f), /Next: open_session, sentinel 1, drizzle task 1 rep 1001/);
    assert.match(out(f), /npx tsx src\/index\.ts attempt -c orm -t drizzle --task 1 --rep 1001 --model claude-opus-5-5 --effort high --max-responses 92/);
    assert.deepEqual(f.ran, []);
    assert.deepEqual(f.dockerCalls, []);
    assert.ok(!fs.existsSync(o.runsRoot));
  });
});

describe("a session left open by a stop", () => {
  /** Opening sentinel and slot 1 done, slot 2 stopped by a service error. Returns when the last attempt ended. */
  async function stopped(voidAt: number) {
    const o = scratch();
    const f = fake({
      attempt: (args, n) => fakeRecord(args, n === voidAt ? { errorResult: { invocation: 1, text: "Claude usage limit reached" }, passAt: null } : {}),
    });
    assert.equal(await runStudy(o, f.deps), 1);
    const ends = judgeRuns(o.runsRoot).all.map((j) => Date.parse(j.attempt.record.endedAt!));
    return { o: { ...o, maxAttempts: 1 }, end: Math.max(...ends) };
  }
  // Records written after the restart are dated just after `now`.
  const resume = async (o: Parameters<typeof runStudy>[0], now: number) => {
    let n = 0;
    const f = fake({ now: () => now, attempt: (args) => fakeRecord(args, { startMs: now + ++n * 1000 }) });
    assert.equal(await runStudy(o, f.deps), 0, out(f));
    return f;
  };

  test("carries on in it within the hour", async () => {
    const { o, end } = await stopped(3);
    assert.deepEqual((await resume(o, end + 59 * 60_000)).ran, [key(2), sentinel(2)]);
  });

  test("closes it and opens a new one after an hour", async () => {
    const { o, end } = await stopped(3);
    const f = await resume(o, end + 61 * 60_000);
    assert.deepEqual(f.ran, [sentinel(2), sentinel(3), key(2), sentinel(4)]);
    assert.match(out(f), /left open for over an hour/);
  });

  test("re-runs a void opening sentinel and keeps that session", async () => {
    const { o, end } = await stopped(1);
    assert.deepEqual((await resume(o, end + 48 * 3_600_000)).ran, [sentinel(1), key(1), sentinel(2)]);
  });
});
