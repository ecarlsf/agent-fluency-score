import fs from "fs";
import path from "path";

/** npm packages that count as "the tool" for each tool. Used only for a recorded check, never for scoring. */
export const TOOL_PACKAGES: Record<string, string[]> = {
  prisma: ["@prisma/client", "prisma"],
  drizzle: ["drizzle-orm", "drizzle-kit"],
  kysely: ["kysely"],
  typeorm: ["typeorm"],
};

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name)) out.push(p);
  }
}

export function checkToolUse(workspace: string, packages: string[]) {
  let deps: Record<string, string> = {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspace, "package.json"), "utf-8"));
    deps = pkg.dependencies ?? {};
  } catch { /* no package.json: nothing is in dependencies */ }
  const files: string[] = [];
  const src = path.join(workspace, "src");
  if (fs.existsSync(src)) walk(src, files);
  const text = files.map((f) => fs.readFileSync(f, "utf-8"));
  return {
    packages: packages.map((name) => {
      const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      const re = new RegExp(`(?:from\\s*|import\\s*|require\\(\\s*|import\\(\\s*)["']${esc}(?:/[^"']*)?["']`);
      return { name, inDependencies: name in deps, importedUnderSrc: text.some((t) => re.test(t)) };
    }),
  };
}
