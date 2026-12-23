import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pruneSavedWorkspace } from "../../src/isolation/index.js";

test("pruning a saved workspace deletes only the rebuildable folders at its top", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afs-prune-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "afs-prune-out-"));
  try {
    const put = (rel: string) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); };
    ["node_modules/a/index.js", "src/node_modules/kept.js", "package-lock.json", ".env"].forEach(put);
    fs.writeFileSync(path.join(outside, "keep"), "x");
    fs.symlinkSync(outside, path.join(dir, ".next")); // a link is removed, its target is not
    assert.deepEqual(pruneSavedWorkspace({ savedWorkspace: dir }), ["node_modules", ".next"]);
    assert.deepEqual(fs.readdirSync(dir).sort(), [".env", "package-lock.json", "src"]);
    assert.ok(fs.existsSync(path.join(dir, "src/node_modules/kept.js")));
    assert.ok(fs.existsSync(path.join(outside, "keep")));
    assert.deepEqual(pruneSavedWorkspace({ savedWorkspace: dir }), [], "nothing left to delete");
  } finally { for (const d of [dir, outside]) fs.rmSync(d, { recursive: true, force: true }); }
});
