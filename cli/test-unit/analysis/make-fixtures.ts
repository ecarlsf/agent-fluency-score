/**
 * Writes the committed fixture attempts under test-unit/analysis/fixtures/<name>/ (attempt.json and transcripts,
 * laid out as one rep directory of docs/RUN_LOG_FORMAT.md). Run from cli/:
 *   npx tsx test-unit/analysis/make-fixtures.ts
 * fixtures.test.ts checks that the committed files equal what this produces.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { makeAttempt, type FakeAttempt, type FakeSpec } from "../../src/analysis/fake-record.js";

const T0 = Date.UTC(2027, 0, 4, 9, 0, 0);
const base = (o: Partial<FakeSpec>): FakeSpec => ({ tool: "kysely", task: 2, rep: 3, startMs: T0, costs: [1.25], passAt: 1, ...o });

export const FIXTURES: Record<string, FakeSpec> = {
  "pass-unaided": base({}),
  "pass-recovered": base({ costs: [1.1, 0.4, 0.3], passAt: 3, webSearches: 2, webFetches: 1 }),
  "never-pass": base({ costs: [1.0, 0.5, 0.5, 0.5], passAt: null }),
  "cap-reached": base({ costs: [1.0, null], passAt: null, capOnLast: "responses" }),
  "void-rate-limit": base({ costs: [0.9], passAt: null, errorResult: { invocation: 1, text: "API Error: 429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\"}}" } }),
  "agent-error-not-service": base({ costs: [0.9], passAt: null, errorResult: { invocation: 1, text: "Execution stopped: the tool call failed." } }),
  "void-silence": base({ costs: [1.2], passAt: 1, silence: { invocation: 1, ms: 6 * 60_000 } }),
  "silence-under-limit": base({ costs: [1.2], passAt: 1, silence: { invocation: 1, ms: 4 * 60_000 } }),
  "void-wrong-model": base({ model: "claude-sonnet-5-5" }),
  "pinned-model-dated": base({ model: "claude-opus-5-5-20261101" }),
  "void-isolation": base({ isolationVoids: ["agent requested this repository's address in a WebFetch call"] }),
  "void-harness-error": base({ costs: [1.0], passAt: null, harnessError: true }),
  "running": base({ status: "running" }),
  "transcript-missing": base({}),
  "no-isolation": base({ testDefault: true }),
  "void-killed-no-cap": base({ costs: [1.0, null], passAt: null }),
  "void-process-error": base({ costs: [1.0, 0.4], passAt: null, processError: true }),
  "void-missing-cost": base({ costs: [1.0], passAt: null, missingCost: true }),
  "void-no-session": base({ costs: [1.0], passAt: null, noSession: true }),
  "void-recovery-model": base({ costs: [1.2, 0.3], passAt: 2, recoveryModel: "claude-haiku-5-5" }),
};

export function writeFixture(dir: string, a: FakeAttempt, drop: string[] = []) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "attempt.json"), JSON.stringify(a.record, null, 2) + "\n");
  for (const [f, text] of Object.entries(a.transcripts)) if (!drop.includes(f)) fs.writeFileSync(path.join(dir, f), text);
}

export const DROPS: Record<string, string[]> = { "transcript-missing": ["transcript-inv1.jsonl"] };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
  for (const [name, spec] of Object.entries(FIXTURES)) writeFixture(path.join(root, name), makeAttempt(spec), DROPS[name]);
  console.log(`Wrote ${Object.keys(FIXTURES).length} fixtures to ${root}`);
}
