import type { Task } from "../types.js";

import { TOOL_DISPLAY_NAMES } from "../tasks/orm.js";

export function toolDisplayName(tool: string): string {
  return TOOL_DISPLAY_NAMES[tool] ?? tool.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function resolveTaskPrompt(task: Task, tool: string): string {
  return task.prompt.replace(/\{\{tool\}\}/g, toolDisplayName(tool));
}
