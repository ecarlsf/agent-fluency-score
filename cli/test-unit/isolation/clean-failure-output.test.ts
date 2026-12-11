import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanFailureOutput, replaceAbsolutePaths, truncateHeadWeighted, PATH_TOKEN } from "../../src/isolation/index.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const V1 = ["v1-typeorm-0-testError.txt", "v1-prisma-1-testError.txt", "v1-drizzle-2-testError.txt"];
const CODE_FRAME = /^\s*>?\s*\d+\s*\|/m;

for (const name of V1) {
  test(`v1.0 sample ${name}: no paths, no code frames, no colour codes`, () => {
    const out = cleanFailureOutput(fx(name));
    assert.doesNotMatch(out, /\/Users\//);
    assert.doesNotMatch(out, /eric_mac_studio|agent-fluency-score/);
    assert.doesNotMatch(out, CODE_FRAME);
    assert.doesNotMatch(out, /^\s*at\s/m);
    assert.doesNotMatch(out, /\u001b/);
    assert.doesNotMatch(out, /\.spec\.ts:\d+/, "test file locations are removed from titles");
  });

  test(`v1.0 sample ${name}: keeps every test name and failure mark`, () => {
    const raw = fx(name);
    const out = cleanFailureOutput(raw);
    const titles = [...raw.matchAll(/› ([^›\n]+?) \(\d+(?:\.\d+)?m?s\)$/gm)].map((m) => m[1]);
    assert.ok(titles.length > 5);
    for (const t of titles) assert.ok(out.includes(t), `missing test name: ${t}`);
    assert.equal((out.match(/✘/g) ?? []).length, (raw.match(/✘/g) ?? []).length);
  });
}

test("v1.0 TypeORM sample keeps the assertion message and drops the quoted test line", () => {
  const raw = fx("v1-typeorm-0-testError.txt");
  assert.match(raw, /expect\(res\.status\(\)\)\.toBeLessThan\(500\)/, "fixture quotes test source");
  const out = cleanFailureOutput(raw);
  assert.match(out, /Error: expect\(received\)\.toBeLessThan\(expected\)/);
  assert.match(out, /Expected: < 500/);
  assert.match(out, /Received:\s+500/);
  assert.match(out, /1\) Tier 1 — Basic Setup › projects page returns < 500$/m);
  assert.doesNotMatch(out, /request\.get\("\/projects"\)/);
  assert.doesNotMatch(out, /toBeLessThan\(500\)/);
});

test("synthetic full Playwright output: frames, attachments and hints removed; messages and routes kept", () => {
  const out = cleanFailureOutput(fx("synthetic-playwright-full.txt"));
  for (const gone of ["/home/runner", "/Users/someone", "file://", "trace.zip", "show-report", "show-trace", "attachment #1", "body.items.map", "Object.<anonymous>"]) {
    assert.ok(!out.includes(gone), `still contains ${gone}`);
  }
  for (const kept of ["Task 3 › paginates in id order", "Expected: [4, 5, 6]", "Received: [1, 2, 3]",
    "connect ECONNREFUSED 127.0.0.1:3000", "GET http://localhost:3000/api/tasks?status=todo", "1 failed", "1 passed (4.2s)"]) {
    assert.ok(out.includes(kept), `lost ${kept}`);
  }
});

test("build output keeps its code frame (agent's own file), maps the workspace to '.', drops frames and other paths", () => {
  const ws = "/private/var/folders/xy/abc123/T/afs-attempt-0042/workspace";
  const out = cleanFailureOutput(fx("synthetic-build-error.txt"), { kind: "build", knownRoots: { [ws]: "." } });
  assert.match(out, /\.\/src\/app\/api\/tasks\/route\.ts:14:7/);
  assert.match(out, /> 14 \|\s+projectId: r\.projectId,/);
  assert.match(out, /Type error: Property 'projectId' does not exist/);
  assert.doesNotMatch(out, /\/private|folders|afs-attempt/);
  assert.doesNotMatch(out, /^\s*at\s/m);
});

test("known roots are replaced before the generic rule", () => {
  const out = cleanFailureOutput("Error in /workspace/src/db.ts:3:1 and /opt/x/y", { kind: "build", knownRoots: { "/workspace": "." } });
  assert.equal(out, `Error in ./src/db.ts:3:1 and ${PATH_TOKEN}`);
});

test("absolute paths: POSIX, file URLs and Windows paths replaced; API routes and URLs kept", () => {
  assert.equal(replaceAbsolutePaths("at /Users/a/b/c.spec.ts:22:26"), `at ${PATH_TOKEN}`);
  assert.equal(replaceAbsolutePaths("see file:///home/x/y.ts:1"), `see ${PATH_TOKEN}`);
  assert.equal(replaceAbsolutePaths("C:\\Users\\me\\t.spec.ts failed"), `${PATH_TOKEN} failed`);
  assert.equal(replaceAbsolutePaths("(/tmp/afs_iso_ws.1/x)"), `(${PATH_TOKEN})`);
  assert.equal(replaceAbsolutePaths("GET /api/tasks returned 500"), "GET /api/tasks returned 500");
  assert.equal(replaceAbsolutePaths("http://localhost:3000/projects/1"), "http://localhost:3000/projects/1");
  assert.equal(replaceAbsolutePaths("page /projects failed"), "page /projects failed");
});

test("head-weighted truncation: fixed length, two thirds from the start", () => {
  const text = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
  const out = truncateHeadWeighted(text, 3000);
  assert.ok(out.length <= 3000, `length ${out.length}`);
  assert.ok(out.length >= 2990);
  assert.ok(out.startsWith("line 0\nline 1\n"));
  assert.ok(out.endsWith("line 1999"));
  const marker = out.match(/\[\.\.\. (\d+) characters cut \.\.\.\]/);
  assert.ok(marker);
  const [head, tail] = out.split(marker[0]);
  assert.ok(head.length > 1.9 * tail.length && head.length < 2.1 * tail.length, `${head.length} / ${tail.length}`);
  assert.equal(head.length - 2 + tail.length - 2 + Number(marker[1]), text.length);
});

test("short output is not truncated; the cleaned v1.0 samples fit 3000 characters", () => {
  assert.equal(truncateHeadWeighted("abc", 3000), "abc");
  for (const name of V1) assert.ok(cleanFailureOutput(fx(name)).length <= 3000);
  assert.ok(cleanFailureOutput("x".repeat(10000), { maxLength: 500 }).length <= 500);
});

test("the rule is deterministic", () => {
  const raw = fx("synthetic-playwright-full.txt");
  assert.equal(cleanFailureOutput(raw), cleanFailureOutput(raw));
});
