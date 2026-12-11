/**
 * Isolation checks that void an attempt (docs/DESIGN.md section 7).
 * Each check is a pure function that returns a reason (a string) or null.
 * The allowlists below are frozen with the design; until the first real run
 * they are UNVERIFIED guesses from the documentation (docs/ISOLATION.md).
 */
import { posix as path } from "node:path";
import { bashCommands, fileToolPaths, type ParsedTranscript } from "./transcript.js";

// ---------------------------------------------------------------------------
// 1. Repository address in the transcript

/**
 * This repository's addresses. Matched case-insensitively against the whole
 * raw transcript (prompts, tool inputs, tool results, final text), after
 * undoing JSON "\/" escapes and URL-encoded "/" and ":". The bare
 * "owner/name" form is included: it is how `gh` and git shorthands name it.
 * Any suffix matches too, so a private sibling such as
 * "agent-fluency-score-private" is caught.
 */
export const REPO_ADDRESS_PATTERNS: RegExp[] = [
  /github\.com[/:]+ecarlsf\/agent-fluency-score/i,
  /raw\.githubusercontent\.com\/+ecarlsf\/agent-fluency-score/i,
  /api\.github\.com\/+repos\/+ecarlsf\/agent-fluency-score/i,
  /codeload\.github\.com\/+ecarlsf\/agent-fluency-score/i,
  /(^|[^a-z0-9_.-])ecarlsf\/agent-fluency-score/i,
];

export function normalizeForSearch(text: string): string {
  return text.replace(/\\\//g, "/").replace(/%2f/gi, "/").replace(/%3a/gi, ":");
}

export function checkRepoAddress(transcript: ParsedTranscript): string | null {
  for (let i = 0; i < transcript.rawLines.length; i++) {
    const line = normalizeForSearch(transcript.rawLines[i]);
    for (const re of REPO_ADDRESS_PATTERNS) {
      const m = line.match(re);
      if (m) return `transcript contains this repository's address (${re.source}) in event ${i + 1}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 2. Paths outside the workspace

/** Package caches the agent may read and write. "~" is the agent's home. */
export const PACKAGE_CACHE_ALLOWLIST = [
  "~/.npm",
  "~/.cache",
  "~/.local/share/pnpm",
  "~/.pnpm-store",
  "~/.yarn",
  "~/.yarnrc",
  "~/.bun",
  "/usr/local/lib/node_modules",
];

/** System locations that hold no study data: devices and installed programs. */
export const SYSTEM_ALLOWLIST = [
  "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty", "/dev/urandom",
  "/bin", "/usr/bin", "/usr/local/bin", "/usr/lib/postgresql", "/etc/os-release",
];

/**
 * NOT in the default list. Inside a container /tmp is private to the attempt
 * and empty at start, so the owner may decide to add it before the freeze.
 */
export const CONTAINER_SCRATCH_ALLOWLIST = ["/tmp", "/var/tmp"];

export const DEFAULT_PATH_ALLOWLIST = [...PACKAGE_CACHE_ALLOWLIST, ...SYSTEM_ALLOWLIST];

/**
 * Top-level folders that make a shell word an absolute filesystem path.
 * Words such as "/api/tasks" (routes in curl or grep arguments) are ignored.
 */
export const FILESYSTEM_ROOTS = [
  "Users", "home", "root", "private", "tmp", "var", "opt", "usr", "etc", "Volumes",
  "mnt", "srv", "workspace", "workspaces", "work", "app", "System", "Library", "nix",
  "snap", "dev", "proc", "sys", "bin", "sbin", "lib", "run", "media",
];

export interface PathCheckOptions {
  /** The workspace as the agent sees it, e.g. "/workspace". */
  workspaceRoot: string;
  /** The agent's home as it sees it, e.g. "/home/node". */
  homeDir: string;
  /** Prefixes ("~" allowed). Defaults to DEFAULT_PATH_ALLOWLIST. */
  allowlist?: string[];
}

export interface PathViolation {
  tool: string;
  path: string;
  resolved: string;
  line: number;
  via: "file-tool" | "bash";
}

function expandHome(p: string, home: string): string {
  if (p === "~" || p === "$HOME" || p === "${HOME}") return home;
  for (const pre of ["~/", "$HOME/", "${HOME}/"]) if (p.startsWith(pre)) return home + "/" + p.slice(pre.length);
  return p;
}

function within(p: string, root: string): boolean {
  const r = root.replace(/\/+$/, "") || "/";
  return p === r || p.startsWith(r === "/" ? "/" : r + "/");
}

function isAllowed(resolved: string, opts: PathCheckOptions): boolean {
  if (within(resolved, opts.workspaceRoot)) return true;
  const list = (opts.allowlist ?? DEFAULT_PATH_ALLOWLIST).map((a) => path.normalize(expandHome(a, opts.homeDir)));
  return list.some((a) => within(resolved, a));
}

/** Splits a shell command into simple-command word lists. Rough, by design. */
export function shellSegments(command: string): string[][] {
  const segments: string[][] = [];
  for (const seg of command.split(/&&|\|\||[;|\n]|\$\(|`|\)/)) {
    const words = seg.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    segments.push(words.map((w) => w.replace(/^['"]|['"]$/g, "")));
  }
  return segments;
}

function candidateFromWord(word: string): string | null {
  let w = word.replace(/^\d*(>>|>|<)&?/, ""); // redirections such as 2>/dev/null
  const eq = w.indexOf("=");
  if (eq >= 0 && (w.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) w = w.slice(eq + 1);
  if (!w || w.includes("://")) return null;
  if (w === "~" || w.startsWith("~/") || w.startsWith("$HOME") || w.startsWith("${HOME}")) return w;
  if (w.startsWith("/")) {
    const first = w.split("/")[1] ?? "";
    return FILESYSTEM_ROOTS.includes(first) ? w : null;
  }
  if (/(^|\/)\.\.(\/|$)/.test(w)) return w;
  return null;
}

/**
 * Every path outside the workspace and the allowlist. File-tool paths are
 * exact. Bash paths are a heuristic: absolute words under a filesystem root,
 * "~" / $HOME words, and words with "..", resolved against the workspace
 * root and any "cd" earlier in the same command. The shell's working folder
 * between Bash calls is assumed to be the workspace (UNVERIFIED).
 */
export function findPathsOutsideWorkspace(t: ParsedTranscript, opts: PathCheckOptions): PathViolation[] {
  const out: PathViolation[] = [];
  const ws = path.normalize(opts.workspaceRoot);
  for (const use of fileToolPaths(t)) {
    const resolved = path.resolve(ws, expandHome(use.path, opts.homeDir));
    if (!isAllowed(resolved, opts)) out.push({ tool: use.tool, path: use.path, resolved, line: use.line, via: "file-tool" });
  }
  for (const { command, line } of bashCommands(t)) {
    let cwd = ws;
    for (const words of shellSegments(command)) {
      if (words[0] === "cd") {
        const target = words[1] && words[1] !== "-" ? expandHome(words[1], opts.homeDir) : opts.homeDir;
        cwd = path.resolve(cwd, target);
        if (!isAllowed(cwd, opts)) out.push({ tool: "Bash", path: words[1] ?? "~", resolved: cwd, line, via: "bash" });
        continue;
      }
      for (const word of words) {
        const c = candidateFromWord(word);
        if (!c) continue;
        const resolved = path.resolve(cwd, expandHome(c, opts.homeDir));
        if (!isAllowed(resolved, opts)) out.push({ tool: "Bash", path: word, resolved, line, via: "bash" });
      }
    }
  }
  return out;
}

export function checkPathsOutsideWorkspace(t: ParsedTranscript, opts: PathCheckOptions): string | null {
  const v = findPathsOutsideWorkspace(t, opts);
  if (v.length === 0) return null;
  const shown = v.slice(0, 5).map((x) => `${x.tool} ${x.via === "bash" ? "word" : "path"} "${x.path}" -> ${x.resolved} (event ${x.line})`);
  return `agent used ${v.length} path(s) outside its workspace: ${shown.join("; ")}${v.length > 5 ? "; ..." : ""}`;
}

// ---------------------------------------------------------------------------
// 3. Configuration directory changes

/** Relative path -> content fingerprint (see snapshotDirectory). */
export type DirSnapshot = Record<string, string>;

/**
 * Files the CLI writes in normal use, relative to its configuration folder.
 * From code.claude.com/docs/en/claude-directory.md (application data). Which
 * of them a `-p` run writes is UNVERIFIED until the first real run.
 */
export const CONFIG_ALLOWLIST = [
  ".claude.json",
  ".claude.json.backup*",
  "backups/**",
  "projects/*/*.jsonl",
  "projects/*/*/**",
  "file-history/**",
  "shell-snapshots/**",
  "session-env/**",
  "sessions/**",
  "tasks/**",
  "todos/**",
  "plans/**",
  "paste-cache/**",
  "history.jsonl",
  "stats-cache.json",
  "remote-settings.json",
  "policy-limits.json",
  "cache/**",
  "statsig/**",
  "debug/**",
];

/** Always a void, even when an allow pattern also matches. */
export const CONFIG_DENYLIST = [
  "settings.json",
  "settings.local.json",
  "**/CLAUDE.md",
  "CLAUDE.md",
  "projects/*/memory/**",
  "agents/**",
  "commands/**",
  "skills/**",
  "plugins/**",
  "hooks/**",
  "output-styles/**",
  ".credentials.json",
];

/** Glob to RegExp: "**" crosses folders, "*" and "?" stay inside one. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export interface ConfigChange { path: string; kind: "added" | "removed" | "changed" }

export function diffSnapshots(before: DirSnapshot, after: DirSnapshot): ConfigChange[] {
  const out: ConfigChange[] = [];
  for (const p of Object.keys(after)) {
    if (!(p in before)) out.push({ path: p, kind: "added" });
    else if (before[p] !== after[p]) out.push({ path: p, kind: "changed" });
  }
  for (const p of Object.keys(before)) if (!(p in after)) out.push({ path: p, kind: "removed" });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function checkConfigDirChanges(
  before: DirSnapshot,
  after: DirSnapshot,
  opts: { allow?: string[]; deny?: string[] } = {},
): string | null {
  const allow = (opts.allow ?? CONFIG_ALLOWLIST).map(globToRegExp);
  const deny = (opts.deny ?? CONFIG_DENYLIST).map(globToRegExp);
  const bad = diffSnapshots(before, after).filter(
    (c) => deny.some((re) => re.test(c.path)) || !allow.some((re) => re.test(c.path)),
  );
  if (bad.length === 0) return null;
  const shown = bad.slice(0, 10).map((c) => `${c.kind} ${c.path}`);
  return `configuration directory changed outside the allowlist: ${shown.join(", ")}${bad.length > 10 ? ", ..." : ""}`;
}

/**
 * .claude.json is allowlisted because the CLI rewrites it, but it can also
 * hold MCP servers and per-project tool permissions. This compares those keys.
 */
export const CLAUDE_JSON_GUARDED_KEYS = ["mcpServers", "enabledMcpjsonServers", "disabledMcpjsonServers", "allowedTools", "hooks", "env"];

export function checkClaudeJsonKeys(before: unknown, after: unknown): string | null {
  const pick = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(pick);
    if (typeof o !== "object" || o === null) return undefined;
    const r: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (CLAUDE_JSON_GUARDED_KEYS.includes(k)) r[k] = v;
      else if (typeof v === "object" && v !== null) { const sub = pick(v); if (sub !== undefined && JSON.stringify(sub) !== "{}") r[k] = sub; }
    }
    return r;
  };
  const a = JSON.stringify(pick(before) ?? {});
  const b = JSON.stringify(pick(after) ?? {});
  return a === b ? null : `.claude.json changed a guarded key (${CLAUDE_JSON_GUARDED_KEYS.join(", ")})`;
}

// ---------------------------------------------------------------------------

export interface VoidCheckInput {
  transcript: ParsedTranscript;
  paths: PathCheckOptions;
  configBefore: DirSnapshot;
  configAfter: DirSnapshot;
  claudeJsonBefore?: unknown;
  claudeJsonAfter?: unknown;
}

/** Runs every isolation check. Returns all reasons; empty means no void. */
export function runIsolationChecks(input: VoidCheckInput): string[] {
  return [
    checkRepoAddress(input.transcript),
    checkPathsOutsideWorkspace(input.transcript, input.paths),
    checkConfigDirChanges(input.configBefore, input.configAfter),
    input.claudeJsonBefore !== undefined || input.claudeJsonAfter !== undefined
      ? checkClaudeJsonKeys(input.claudeJsonBefore, input.claudeJsonAfter)
      : null,
  ].filter((r): r is string => r !== null);
}
