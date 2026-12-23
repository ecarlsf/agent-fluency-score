/**
 * Filesystem helpers with side effects, kept apart from the pure checks:
 * fingerprint a folder, remove symlinks that leave the workspace, move an
 * attempt's files out of reach, and scrub account data from a saved
 * configuration folder.
 */
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import type { DirSnapshot } from "./void-checks.js";
import type { AttemptPaths } from "./container.js";
import { CONTAINER_WORKSPACE } from "./container.js";

/** Relative path -> "sha256:<hex>" for files, "link:<target>" for symlinks. Folders are implied. */
export function snapshotDirectory(root: string): DirSnapshot {
  const out: DirSnapshot = {};
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names.sort()) {
      const full = join(dir, name);
      const rel = relative(root, full).split(sep).join("/");
      const st = lstatSync(full);
      if (st.isSymbolicLink()) out[rel] = "link:" + readlinkSync(full);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) out[rel] = "sha256:" + createHash("sha256").update(readFileSync(full)).digest("hex");
      else out[rel] = "special";
    }
  };
  walk(root);
  return out;
}

/**
 * Removes every symlink under root whose target leaves the workspace, before
 * the harness copies or reads the workspace on the host. Targets are judged
 * as the container saw them: an absolute target must lie under
 * containerRoot (default "/workspace"); a relative one must stay under root.
 * Absolute targets inside containerRoot are also removed: on the host they
 * would point at a different place. Returns the removed links (relative path
 * and target) for the run log. Does not follow links while walking.
 */
export function removeEscapingSymlinks(root: string, containerRoot: string = CONTAINER_WORKSPACE): { path: string; target: string }[] {
  const removed: { path: string; target: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        const target = readlinkSync(full);
        const relDir = relative(root, dirname(full)).split(sep).join("/");
        const inContainer = posix.resolve(posix.join(containerRoot, relDir), target);
        const inside = !target.startsWith("/") && (inContainer === containerRoot || inContainer.startsWith(containerRoot + "/"));
        if (!inside) {
          unlinkSync(full);
          removed.push({ path: relative(root, full).split(sep).join("/"), target });
        }
      } else if (st.isDirectory()) walk(full);
    }
  };
  walk(root);
  return removed;
}

/**
 * Moves the workspace from attempts/<id>/ to saved/<id>/ once the agent
 * container is gone. No later container mounts anything under saved/.
 */
export function moveWorkspaceToSaved(p: AttemptPaths): void {
  mkdirSync(p.savedRoot, { recursive: true });
  renameSync(p.workspace, p.savedWorkspace);
}

/** Folders npm and Next.js rebuild from the saved files. Together about 600 MB per attempt. */
export const REBUILDABLE_FOLDERS = ["node_modules", ".next"];

/**
 * Deletes the rebuildable folders from a saved workspace, so that a study fits on the disk. The lockfile and all
 * source stay. Call it last: installed versions and the isolation checks are read before. Returns what was deleted.
 */
export function pruneSavedWorkspace(p: Pick<AttemptPaths, "savedWorkspace">): string[] {
  return REBUILDABLE_FOLDERS.filter((name) => {
    const full = join(p.savedWorkspace, name);
    if (!lstatSync(full, { throwIfNoEntry: false })) return false;
    rmSync(full, { recursive: true, force: true, maxRetries: 3 });
    return true;
  });
}

/**
 * Keys removed from saved JSON state files. The names are the ones the CLI
 * uses for account data. Checked against the smoke test's saved folder on
 * 2.1.323: a token-authenticated `-p` run wrote `userID` and `machineID` and
 * no `oauthAccount`. The other names are kept in case a later run writes them.
 */
export const ACCOUNT_KEYS = [
  "oauthAccount", "userID", "anonymousId", "accountUuid", "organizationUuid", "organizationName",
  "emailAddress", "email", "displayName", "organizationRole", "workspaceRole", "primaryApiKey",
  "customApiKeyResponses", "s1mAccessCache", "subscriptionNoticeCount", "machineID",
];
/** Files removed outright from a saved configuration folder. */
// policy-limits.json.stamp.json holds a hash that identifies the account.
export const ACCOUNT_FILES = [".credentials.json", "policy-limits.json.stamp.json"];

function scrubValue(v: unknown, removed: string[], at: string): unknown {
  if (Array.isArray(v)) return v.map((x, i) => scrubValue(x, removed, `${at}[${i}]`));
  if (typeof v !== "object" || v === null) return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (ACCOUNT_KEYS.includes(k)) { removed.push(`${at}.${k}`); continue; }
    out[k] = scrubValue(val, removed, `${at}.${k}`);
  }
  return out;
}

/**
 * Scrubs account data from a saved configuration folder before it is kept or
 * published: deletes ACCOUNT_FILES, and removes ACCOUNT_KEYS from
 * `.claude.json` and every JSON file under `backups/`. Run it AFTER the
 * configuration void check, which compares file contents. Returns what it
 * removed, for the run log.
 */
export function scrubSavedConfig(dir: string): string[] {
  const removed: string[] = [];
  for (const f of ACCOUNT_FILES) {
    const full = join(dir, f);
    if (existsSync(full)) { rmSync(full); removed.push(f); }
  }
  const jsonFiles = [".claude.json"];
  const backups = join(dir, "backups");
  if (existsSync(backups)) for (const n of readdirSync(backups)) jsonFiles.push(join("backups", n));
  for (const rel of jsonFiles) {
    const full = join(dir, rel);
    if (!existsSync(full) || !lstatSync(full).isFile()) continue;
    let data: unknown;
    try { data = JSON.parse(readFileSync(full, "utf8")); } catch { continue; }
    const before = removed.length;
    const clean = scrubValue(data, removed, rel);
    if (removed.length > before) writeFileSync(full, JSON.stringify(clean, null, 2) + "\n");
  }
  return removed;
}
