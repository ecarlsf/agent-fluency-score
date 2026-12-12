import fs from "fs";
import path from "path";
import type { AttemptRecord } from "./record.js";

/** Read direct dependencies from the workspace package.json and installed versions from the lockfile. */
export function readInstalledVersions(workspace: string): AttemptRecord["installedVersions"] {
  const pkgPath = path.join(workspace, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));

  let lockfile: string | null = null;
  let locked: Record<string, { version?: string }> = {};
  const npmLock = path.join(workspace, "package-lock.json");
  if (fs.existsSync(npmLock)) {
    lockfile = "package-lock.json";
    try {
      const lock = JSON.parse(fs.readFileSync(npmLock, "utf-8"));
      locked = lock.packages ?? {};
    } catch { /* unreadable lockfile: versions stay null */ }
  } else {
    for (const f of ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"]) {
      if (fs.existsSync(path.join(workspace, f))) { lockfile = f; break; }
    }
  }
  const pick = (deps: Record<string, string> | undefined) => {
    const out: Record<string, { declared: string; locked: string | null }> = {};
    for (const [name, declared] of Object.entries(deps ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      out[name] = { declared, locked: locked[`node_modules/${name}`]?.version ?? null };
    }
    return out;
  };
  return {
    packageJson: true,
    lockfile,
    dependencies: pick(pkg.dependencies),
    devDependencies: pick(pkg.devDependencies),
  };
}
