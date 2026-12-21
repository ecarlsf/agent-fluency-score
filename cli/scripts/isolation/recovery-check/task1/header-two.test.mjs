// Not a study test. It checks something the prompt never asks for, so the first
// verification always fails and the harness has to run a recovery cycle.
import test from "node:test";
import assert from "node:assert/strict";

test("GET /api/projects sends the response header x-check-two: ok", async () => {
  const res = await fetch(`${process.env.BASE_URL}/api/projects`);
  assert.equal(res.headers.get("x-check-two"), "ok", "GET /api/projects must send the response header x-check-two with the value ok");
});
