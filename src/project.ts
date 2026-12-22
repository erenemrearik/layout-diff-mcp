import path from "node:path";

/**
 * Resolves a path in the user's project. Not every client starts the server there: Claude Code
 * names the folder in CLAUDE_PROJECT_DIR, others can set LAYOUT_DIFF_PROJECT_DIR.
 */
export function projectPath(...parts: string[]): string {
  const root = process.env.LAYOUT_DIFF_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || ".";
  return path.resolve(root, ...parts);
}
