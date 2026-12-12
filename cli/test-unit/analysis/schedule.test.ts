import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { TASKS, TOOLS } from "../../src/analysis/constants.js";
import { checkSchedule, makeSchedule, nextAction, type SlotState } from "../../src/analysis/schedule.js";

test("every block holds every (tool, task) pair once, with rep = block", () => {
  const s = makeSchedule(2027);
  assert.equal(s.slots.length, 100);
  assert.deepEqual(checkSchedule(s), []);
  for (let b = 1; b <= 5; b++) {
    const block = s.slots.filter((x) => x.block === b);
    assert.equal(block.length, 20);
    const keys = new Set(block.map((x) => `${x.tool}/${x.task}`));
    assert.equal(keys.size, 20);
    for (const tool of TOOLS) for (const task of TASKS) assert.ok(keys.has(`${tool}/${task}`));
    assert.ok(block.every((x) => x.rep === b));
  }
  assert.deepEqual(s.slots.map((x) => x.slot), Array.from({ length: 100 }, (_, i) => i + 1));
});

test("same seed, same schedule; fixed digest so any machine must reproduce it", () => {
  const a = makeSchedule(2027);
  const b = makeSchedule(2027);
  assert.deepEqual(a, b);
  const digest = createHash("sha256").update(JSON.stringify(a.slots)).digest("hex");
  assert.equal(digest, GOLDEN_DIGEST_2027);
});

test("different seeds give different orders", () => {
  assert.notDeepEqual(makeSchedule(1).slots, makeSchedule(2).slots);
});

test("checkSchedule catches a broken block", () => {
  const s = makeSchedule(5);
  s.slots[3] = { ...s.slots[3], tool: s.slots[4].tool, task: s.slots[4].task };
  assert.ok(checkSchedule(s).length > 0);
});

const sched = makeSchedule(11);
const none = (): SlotState[] => sched.slots.map((s) => ({ tool: s.tool, task: s.task, rep: s.rep, state: "none" }));
const sent = (states: SlotState["state"][]): SlotState[] => states.map((st, i) => ({ tool: "drizzle", task: 1, rep: 1001 + i, state: st }));

test("session rule: no session open -> open one with a sentinel", () => {
  const a = nextAction(sched, none(), []);
  assert.equal(a.kind, "open_session");
  if (a.kind === "open_session") { assert.equal(a.rep, 1001); assert.equal(a.tool, "drizzle"); assert.equal(a.task, 1); }
});

test("session rule: session open -> first slot in schedule order", () => {
  const a = nextAction(sched, none(), sent(["valid"]));
  assert.equal(a.kind, "run");
  if (a.kind === "run") assert.equal(a.slot.slot, 1);
});

test("session rule: a void slot is re-run in the next slot, before new slots", () => {
  const st = none();
  st[0].state = "valid"; st[1].state = "valid"; st[2].state = "void"; st[3].state = "valid";
  const a = nextAction(sched, st, sent(["valid"]));
  assert.equal(a.kind, "rerun_void");
  if (a.kind === "rerun_void") assert.equal(a.slot.slot, 3);
});

test("session rule: ending a session -> closing sentinel; then the next session opens", () => {
  const st = none(); st[0].state = "valid";
  const close = nextAction(sched, st, sent(["valid"]), true);
  assert.equal(close.kind, "close_session");
  if (close.kind === "close_session") assert.equal(close.rep, 1002);
  const open = nextAction(sched, st, sent(["valid", "valid"]));
  assert.equal(open.kind, "open_session");
  if (open.kind === "open_session") assert.equal(open.rep, 1003);
});

test("session rule: a void sentinel is re-run in place", () => {
  const a = nextAction(sched, none(), sent(["void"]));
  assert.equal(a.kind, "rerun_sentinel");
  if (a.kind === "rerun_sentinel") assert.equal(a.rep, 1001);
});

test("session rule: a running record means wait", () => {
  const st = none(); st[0].state = "running";
  assert.equal(nextAction(sched, st, sent(["valid"])).kind, "wait");
});

test("session rule: all slots valid -> close, then done", () => {
  const st = sched.slots.map((s) => ({ tool: s.tool, task: s.task, rep: s.rep, state: "valid" as const }));
  assert.equal(nextAction(sched, st, sent(["valid"])).kind, "close_session");
  assert.equal(nextAction(sched, st, sent(["valid", "valid"])).kind, "done");
});

// Filled from a first run and then frozen.
const GOLDEN_DIGEST_2027 = "455c6fb1169c31a9326e946650b7cdf363ebeeab288eb7e834d9962f1f9087f9";
