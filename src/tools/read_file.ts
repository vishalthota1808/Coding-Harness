import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import readline from "node:readline";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";
import { hashBuffer, hashFile } from "../file_state.js";

const MAX_LINES = 200;
const MAX_CHARS = 20_000;

export const readFileTool: Tool = {
  definition: {
    name: "read_file",
    description:
      "Read a text file from the workspace with 1-indexed line numbers. Supports optional start_line and end_line.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path to the file to read.",
        },
        start_line: {
          type: "integer",
          description: "1-indexed line number to start reading from (default: 1).",
        },
        end_line: {
          type: "integer",
          description: "1-indexed line number to stop reading at (inclusive).",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },

  async execute(
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ): Promise<string> {
    const rawPath = args.path;
    if (typeof rawPath !== "string" || rawPath.length === 0) {
      throw new Error("Parameter 'path' must be a non-empty string.");
    }

    const startLine = args.start_line ?? 1;
    if (
      typeof startLine !== "number" ||
      !Number.isInteger(startLine) ||
      startLine < 1
    ) {
      throw new Error("Parameter 'start_line' must be an integer >= 1.");
    }

    const endLine = args.end_line;
    if (
      endLine !== undefined &&
      (typeof endLine !== "number" ||
        !Number.isInteger(endLine) ||
        endLine < startLine)
    ) {
      throw new Error("Parameter 'end_line' must be an integer >= start_line.");
    }

    const filePath = await resolveSafePath(ctx.workspaceRoot, rawPath);
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error(`Not a file: ${rawPath}`);
    }
    if (stat.size === 0) {
      ctx.fileState?.recordRead(filePath, hashBuffer(Buffer.alloc(0)));
      return "(empty file)";
    }

    const stream = createReadStream(filePath, { encoding: "utf8" }); //this enalbles us to avoid processing large files.
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity }); //uses the stream and splits into lines

    const outputLines: string[] = [];
    let lineNum = 0;
    let totalChars = 0;
    let truncatedReason: "lines" | "chars" | null = null;

    try {
      for await (const line of rl) {
        if (line.includes("\0")) {
          throw new Error(`Cannot read binary file: ${rawPath}`);
        }

        lineNum++;
        if (lineNum < startLine) continue;
        if (endLine !== undefined && lineNum > endLine) break;

        if (outputLines.length >= MAX_LINES) {
          truncatedReason = "lines";
          break;
        }

        const formatted = `${lineNum}: ${line}`;
        if (totalChars + formatted.length > MAX_CHARS) {
          const remaining = MAX_CHARS - totalChars;
          if (remaining > 0) {
            outputLines.push(formatted.slice(0, remaining) + "...");
          }
          truncatedReason = "chars";
          break;
        }

        outputLines.push(formatted);
        totalChars += formatted.length + 1;
      }
    } finally {
      rl.close();
      stream.destroy();
    }

    if (ctx.fileState) {
      ctx.fileState.recordRead(filePath, await hashFile(filePath));
    }

    if (outputLines.length === 0) {
      return `(start_line ${startLine} is past end of file; file has ${lineNum} lines)`;
    }

    let result = outputLines.join("\n");
    if (truncatedReason === "lines") {
      result += `\n... (truncated at ${MAX_LINES} lines. Use start_line=${startLine + MAX_LINES} to read more.)`;
    } else if (truncatedReason === "chars") {
      result += `\n... (truncated at ${MAX_CHARS} characters.)`;
    }
    return result;
  },
};
