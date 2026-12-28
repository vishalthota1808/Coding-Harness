import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";

const IGNORED_DIRS = new Set([".git", "node_modules", "dist"]);
const MAX_FILES = 200;

export const listFilesTool: Tool = {
  definition: {
    name: "list_files",
    description:
      "List files in the workspace or a subdirectory, ignoring .git, node_modules, and dist.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Relative directory path to list (defaults to '.' for the workspace root).",
        },
      },
      additionalProperties: false,
    },
  },

  async execute(
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ): Promise<string> {
    const rawPath = args.path ?? ".";
    if (typeof rawPath !== "string") {
      throw new Error("Parameter 'path' must be a string.");
    }

    const targetDir = await resolveSafePath(ctx.workspaceRoot, rawPath);
    const stat = await fs.stat(targetDir);
    if (!stat.isDirectory()) {
      throw new Error(`Not a directory: ${rawPath}`);
    }

    const realRoot = await fs.realpath(ctx.workspaceRoot);
    const files: string[] = [];
    let truncated = false;

    async function walk(dir: string): Promise<void> {
      if (truncated) return;

      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (files.length >= MAX_FILES) {
          truncated = true;
          return;
        }

        if (entry.isSymbolicLink()) continue;

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          await walk(fullPath);
        } else if (entry.isFile()) {
          files.push(path.relative(realRoot, fullPath));
        }
      }
    }

    await walk(targetDir);

    if (files.length === 0) {
      return "(no files found)";
    }

    files.sort();
    let output = files.join("\n");
    if (truncated) {
      output += `\n... (truncated at ${MAX_FILES} files)`;
    }
    return output;
  },
};
