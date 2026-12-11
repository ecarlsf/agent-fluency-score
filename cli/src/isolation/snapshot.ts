/**
 * Filesystem helpers with side effects: fingerprint a folder, and move an
 * attempt's files out of reach. Kept apart from the pure checks.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { DirSnapshot } from "./void-checks.js";
import type { AttemptPaths } from "./container.js";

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
 * Moves the workspace from attempts/<id>/ to saved/<id>/ once the agent
 * container is gone. No later container mounts anything under saved/.
 */
export function moveWorkspaceToSaved(p: AttemptPaths): void {
  mkdirSync(p.savedRoot, { recursive: true });
  renameSync(p.workspace, p.savedWorkspace);
}
