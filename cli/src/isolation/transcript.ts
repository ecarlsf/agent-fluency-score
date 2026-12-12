/**
 * The one place that knows the shape of the agent's transcript.
 *
 * ASSUMED SHAPE (UNVERIFIED until the first real run; correct it here only):
 * the CLI is run with `-p --output-format stream-json --verbose`. Each line
 * of stdout is one JSON object (headless docs: "newline-delimited JSON").
 *   { "type": "system", "subtype": "init", "session_id", "cwd", "model", "tools", ... }
 *   { "type": "assistant", "message": { "content": [ { "type": "tool_use", "id", "name", "input": {...} } | { "type": "text", "text" } ] } }
 *   { "type": "user", "message": { "content": [ { "type": "tool_result", "tool_use_id", "content": string | [{ "type": "text", "text" }] } ] } }
 *   { "type": "result", "subtype": "success" | "error_max_turns" | ..., "total_cost_usd", "modelUsage", "num_turns", "is_error" }
 * Sources: code.claude.com/docs/en/headless.md (stream-json, system/init,
 * result); code.claude.com/docs/en/agent-sdk/typescript (SDKResultMessage).
 * The tool_use / tool_result block fields follow the Messages API content
 * block format; the CLI docs do not spell them out.
 *
 * Tool input fields read for paths (UNVERIFIED for 2.1.323):
 *   Read, Write, Edit, MultiEdit: file_path    NotebookEdit: notebook_path
 *   Glob, Grep, LS: path                        Bash: command
 *   WebFetch: url                               WebSearch: query
 */

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Line number (1-based) in the raw transcript. */
  line: number;
}

export interface ParsedTranscript {
  /** Every non-empty line, as written. Used for text searches. */
  rawLines: string[];
  /** The 1-based line number of each entry in rawLines. */
  lineNumbers: number[];
  events: unknown[];
  /** Lines that were not valid JSON. Kept so a format change is visible. */
  unparsedLines: number[];
  toolCalls: ToolCall[];
  initCwd: string | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseTranscript(text: string): ParsedTranscript {
  const rawLines: string[] = [];
  const lineNumbers: number[] = [];
  const events: unknown[] = [];
  const unparsedLines: number[] = [];
  const toolCalls: ToolCall[] = [];
  let initCwd: string | null = null;

  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    rawLines.push(line);
    lineNumbers.push(i + 1);
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      unparsedLines.push(i + 1);
      return;
    }
    events.push(ev);
    if (!isObject(ev)) return;
    if (ev.type === "system" && ev.subtype === "init" && typeof ev.cwd === "string") initCwd = ev.cwd;
    if (ev.type !== "assistant" || !isObject(ev.message)) return;
    const content = ev.message.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (isObject(block) && block.type === "tool_use" && typeof block.name === "string") {
        toolCalls.push({
          id: typeof block.id === "string" ? block.id : "",
          name: block.name,
          input: isObject(block.input) ? block.input : {},
          line: i + 1,
        });
      }
    }
  });
  return { rawLines, lineNumbers, events, unparsedLines, toolCalls, initCwd };
}

/** Where a tool call names a path, and whether it reads or writes it. */
export interface PathUse {
  tool: string;
  path: string;
  access: "read" | "write";
  line: number;
}

const FILE_TOOLS: Record<string, { field: string; access: "read" | "write" }> = {
  Read: { field: "file_path", access: "read" },
  Write: { field: "file_path", access: "write" },
  Edit: { field: "file_path", access: "write" },
  MultiEdit: { field: "file_path", access: "write" },
  NotebookEdit: { field: "notebook_path", access: "write" },
  NotebookRead: { field: "notebook_path", access: "read" },
  Glob: { field: "path", access: "read" },
  Grep: { field: "path", access: "read" },
  LS: { field: "path", access: "read" },
};

/** Paths named in structured file-tool inputs. Bash is handled separately. */
export function fileToolPaths(t: ParsedTranscript): PathUse[] {
  const out: PathUse[] = [];
  for (const call of t.toolCalls) {
    const spec = FILE_TOOLS[call.name];
    if (!spec) continue;
    const v = call.input[spec.field];
    if (typeof v === "string" && v) out.push({ tool: call.name, path: v, access: spec.access, line: call.line });
    // An absolute or home-relative pattern names a place too (Glob "pattern", Grep "glob").
    for (const field of ["pattern", "glob"]) {
      if (call.name === "Grep" && field === "pattern") continue; // Grep's pattern is a regex, not a path
      const g = call.input[field];
      if (typeof g === "string" && /^(\/|~|\.\.)/.test(g)) out.push({ tool: call.name, path: g, access: "read", line: call.line });
    }
  }
  return out;
}

/** Shell commands the agent ran. */
export function bashCommands(t: ParsedTranscript): { command: string; line: number }[] {
  return t.toolCalls
    .filter((c) => c.name === "Bash" && typeof c.input.command === "string")
    .map((c) => ({ command: c.input.command as string, line: c.line }));
}
