import type { Task } from "../types.js";

/** Tool names as the tools write them (DESIGN.md section 4). */
const DISPLAY_NAMES: Record<string, string> = {
  prisma: "Prisma",
  drizzle: "Drizzle ORM",
  kysely: "Kysely",
  typeorm: "TypeORM",
};

export function toolDisplayName(tool: string): string {
  return DISPLAY_NAMES[tool] ?? tool.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function resolveTaskPrompt(task: Task, tool: string): string {
  return task.prompt.replace(/\{\{tool\}\}/g, toolDisplayName(tool));
}
