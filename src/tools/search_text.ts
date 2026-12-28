import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";

const MAX_MATCHES = 50;
const MAX_COLUMNS = 200;

export const searchTextTool: Tool = {
  definition: {
    name: "search_text",
    description:
      "Search for plain text across files in the workspace or a subdirectory using ripgrep (skips .gitignored and binary files).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The text string to search for.",
        },
        path: {
          type: "string",
          description:
            "Relative file or directory path to search in (defaults to '.' for the workspace root).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },

  //we are using rg for fast/efficient text search across files.
  async execute(
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ): Promise<string> {
    const query = args.query;
    if (typeof query !== "string" || query.length === 0) {
      throw new Error("Parameter 'query' must be a non-empty string.");
    }

    const rawPath = args.path ?? ".";
    if (typeof rawPath !== "string") {
      throw new Error("Parameter 'path' must be a string.");
    }

    const target = await resolveSafePath(ctx.workspaceRoot, rawPath);
    const realRoot = await fs.realpath(ctx.workspaceRoot);
    const relTarget = path.relative(realRoot, target) || ".";

    const rgArgs = [
      "--fixed-strings", // literal text match (no regex syntax errors)
      "--line-number", // include 1-indexed line numbers
      "--no-heading", // print path:line:text on every line
      "--with-filename", // always include file path even for a single file
      "--color=never", // plain text output without ANSI codes
      "--max-columns",
      String(MAX_COLUMNS), // cap huge single lines (e.g., minified files)
      "--max-columns-preview", // show a truncated preview instead of omitting the line
      "--", // end of flags (prevents queries like '-f' being parsed as flags)
      query,
      relTarget,
    ];

    return await new Promise<string>((resolve, reject) => {
      const child = spawn("rg", rgArgs, {
        cwd: realRoot,
        stdio: ["ignore", "pipe", "pipe"],
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });

      const matches: string[] = [];
      let leftover = "";
      let stderr = "";
      let truncated = false;

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (truncated) return;
        const lines = (leftover + chunk).split("\n");
        leftover = lines.pop() ?? "";

        for (const line of lines) {
          if (!line) continue;
          if (matches.length >= MAX_MATCHES) {
            truncated = true;
            child.kill();
            return;
          }
          matches.push(line);
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.on("error", (err) => {
        reject(new Error(`Failed to run rg: ${err.message}`));
      });

      child.on("close", (code) => {
        if (!truncated && leftover) {
          if (matches.length >= MAX_MATCHES) {
            truncated = true;
          } else {
            matches.push(leftover);
          }
        }

        // rg exits 0 (matches), 1 (no matches), 2 (error)
        if (!truncated && code !== 0 && code !== 1) {
          reject(new Error(stderr.trim() || `rg exited with code ${code}`));
          return;
        }

        if (matches.length === 0) {
          resolve("(no matches found)");
          return;
        }

        let output = matches.join("\n");
        if (truncated) {
          output += `\n... (truncated at ${MAX_MATCHES} matches)`;
        }
        resolve(output);
      });
    });
  },
};
