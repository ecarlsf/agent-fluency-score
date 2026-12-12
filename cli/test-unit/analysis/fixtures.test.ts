/** The committed fixtures equal what make-fixtures.ts produces, and carry exactly the fields of docs/RUN_LOG_FORMAT.md. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { makeAttempt } from "../../src/analysis/fake-record.js";
import { DROPS, FIXTURES } from "./make-fixtures.js";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

// Field lists copied from docs/RUN_LOG_FORMAT.md (schemaVersion 1).
const TOP = ["schemaVersion", "status", "attemptId", "category", "tool", "task", "rep", "model", "agent", "limits", "environment", "workspace", "isolation", "toolUse", "startedAt", "endedAt", "invocations", "verifications", "outcome", "totals", "harnessError", "installedVersions"];
const INVOCATION = ["index", "kind", "prompt", "sessionId", "exitReason", "capKind", "exitCode", "signal", "startedAt", "endedAt", "durationMs", "costUsd", "modelUsage", "mainModel", "modelsObserved", "modelResponses", "toolCalls", "webSearches", "webFetches", "fetchedUrls", "resultSubtype", "isError", "resultText", "apiDurationMs", "numTurns", "transcriptFile", "stderrFile"];
const OUTCOME = ["unaided", "recovered", "cyclesUsed", "passed", "harnessError", "costUsd", "costComplete", "costToPass", "capReached", "capKind", "capInvocation", "endReason"];
const VERIFICATION = ["afterInvocation", "startedAt", "endedAt", "passed", "failedStep", "failedPhase", "steps", "logFile", "harnessFault", "warmups"];
const TOTALS = ["modelResponses", "webSearches", "webFetches", "toolCalls", "fetchedUrls", "tokensByModel", "agentWallMs", "attemptWallMs"];
const ENV = ["node", "postgres", "postgresTimezone", "os", "starterAppGitHash", "starterAppTreeHash", "starterAppDirty", "harnessGitHash", "harnessDirty"];
const sorted = (xs: string[]) => [...xs].sort();

for (const [name, spec] of Object.entries(FIXTURES)) {
  test(`fixture ${name} is current and has the format's fields`, () => {
    const dir = path.join(FIX, name);
    const want = makeAttempt(spec);
    const rec = JSON.parse(fs.readFileSync(path.join(dir, "attempt.json"), "utf-8"));
    assert.deepEqual(rec, want.record);
    for (const [f, text] of Object.entries(want.transcripts)) {
      if ((DROPS[name] ?? []).includes(f)) assert.ok(!fs.existsSync(path.join(dir, f)));
      else assert.equal(fs.readFileSync(path.join(dir, f), "utf-8"), text);
    }
    assert.deepEqual(sorted(Object.keys(rec)), sorted(TOP));
    assert.deepEqual(sorted(Object.keys(rec.outcome)), sorted(OUTCOME));
    assert.deepEqual(sorted(Object.keys(rec.totals)), sorted(TOTALS));
    assert.deepEqual(sorted(Object.keys(rec.environment)), sorted(ENV));
    for (const inv of rec.invocations) assert.deepEqual(sorted(Object.keys(inv)), sorted(INVOCATION));
    for (const v of rec.verifications) assert.deepEqual(sorted(Object.keys(v)), sorted(VERIFICATION));
    assert.equal(rec.schemaVersion, 1);
    // outcome rules of the format
    if (rec.outcome.passed && rec.outcome.costComplete) assert.equal(rec.outcome.costToPass, rec.outcome.costUsd);
    else assert.equal(rec.outcome.costToPass, null);
  });
}
