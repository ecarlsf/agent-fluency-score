import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../src/analysis/prng.js";

test("same seed, same sequence (values fixed here so any machine must reproduce them)", () => {
  const a = new Rng(12345);
  const seq = Array.from({ length: 5 }, () => a.nextU32());
  const b = new Rng(12345);
  assert.deepEqual(Array.from({ length: 5 }, () => b.nextU32()), seq);
  assert.deepEqual(seq, GOLDEN_12345);
});

test("xoshiro128** matches the published reference sequence for state 1, 2, 3, 4", () => {
  // Reference values from the rand_xoshiro crate's test of Xoshiro128StarStar::from_seed([1, 2, 3, 4]).
  const r = new Rng(0) as any;
  r.s0 = 1; r.s1 = 2; r.s2 = 3; r.s3 = 4;
  const got = Array.from({ length: 10 }, () => r.nextU32());
  assert.deepEqual(got, [11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849, 3729100597, 4258142804]);
});

test("different seeds differ", () => {
  assert.notEqual(new Rng(1).nextU32(), new Rng(2).nextU32());
});

test("int(n) stays in range and covers it", () => {
  const r = new Rng(9);
  const seen = new Set<number>();
  for (let i = 0; i < 2000; i++) { const x = r.int(7); assert.ok(x >= 0 && x < 7); seen.add(x); }
  assert.equal(seen.size, 7);
});

test("float in [0, 1)", () => {
  const r = new Rng(3);
  for (let i = 0; i < 1000; i++) { const x = r.float(); assert.ok(x >= 0 && x < 1); }
});

test("bad seeds are refused", () => {
  assert.throws(() => new Rng(-1));
  assert.throws(() => new Rng(1.5));
  assert.throws(() => new Rng(2 ** 32));
});

// Filled from a first run and then frozen: a change means the generator changed.
const GOLDEN_12345: number[] = [1093274547, 203003357, 3741353573, 3803725158, 4178738660];
