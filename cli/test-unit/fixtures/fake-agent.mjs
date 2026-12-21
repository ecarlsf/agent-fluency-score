#!/usr/bin/env node
// Fake agent CLI for testing the real adapter's spawn, kill and close logic. Behaviour comes from FAKE_MODE.
import { spawn } from "node:child_process";
import fs from "node:fs";
const mode = process.env.FAKE_MODE;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const assistant = (id) => out({ type: "assistant", session_id: "fake-sess", message: { id, role: "assistant", model: "fake-model", content: [{ type: "text", text: "hi" }] } });
const result = () => out({ type: "result", subtype: "success", is_error: false, session_id: "fake-sess", total_cost_usd: 0.75, num_turns: 1, result: `TZ=${process.env.TZ} args=${process.argv.slice(2).join(" ")}`,
  modelUsage: { "fake-model": { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, webSearchRequests: 0, costUSD: 0.75 } } });
if (process.env.FAKE_ARGS_FILE) fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_STDIN_FILE) fs.writeFileSync(process.env.FAKE_STDIN_FILE, fs.readFileSync(0, "utf-8"));
assistant("m1");
if (mode === "bg-holds-stdout") {
  // print a result, leave a background process that inherited stdout, exit 0
  spawn("sleep", [process.env.FAKE_SLEEP ?? "23"], { stdio: ["ignore", "inherit", "inherit"] }).unref();
  result();
  process.exit(0);
} else if (mode === "hang-no-result") {
  spawn("sleep", [process.env.FAKE_SLEEP ?? "24"], { stdio: ["ignore", "inherit", "inherit"] }).unref();
  setInterval(() => {}, 1000);
} else if (mode === "result-then-hang") {
  result();
  setInterval(() => {}, 1000); // never exits on its own
} else if (mode === "many-responses") {
  for (let i = 2; i < 20; i++) assistant("m" + i);
  setInterval(() => {}, 1000);
} else {
  result();
}
