/** Minimal argument parsing for the analysis scripts: --name value, --flag, repeatable values collected. */
export function parseArgs(argv: string[]): { _: string[]; get(n: string): string | undefined; all(n: string): string[]; has(n: string): boolean } {
  const pos: string[] = [];
  const vals = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      if (inline !== undefined) vals.set(k, [...(vals.get(k) ?? []), inline]);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) vals.set(k, [...(vals.get(k) ?? []), argv[++i]]);
      else flags.add(k);
    } else pos.push(a);
  }
  return {
    _: pos,
    get: (n) => vals.get(n)?.at(-1),
    all: (n) => vals.get(n) ?? [],
    has: (n) => flags.has(n) || vals.has(n),
  };
}

export function die(msg: string): never {
  process.stderr.write(msg + "\n");
  process.exit(2);
}
