import fs from "node:fs/promises";
import path from "node:path";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";
import { atomicWriteFile } from "./file_io.js";
import { hashBuffer } from "../file_state.js";

function countLines(content: string): number {
  if (content.length === 0) return 0;
  return content.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

export const writeFileTool: Tool = {
  definition: {
    name: "write_file",
    description:
      "Create a new text file, or completely replace an existing file when rewriting from scratch. To modify part of an existing file, use edit_file instead. Creates missing parent directories automatically and writes atomically.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path to the file to create or overwrite.",
        },
        content: {
          type: "string",
          description:
            "Full content to write to the file. Empty string is allowed.",
        },
      },
      required: ["path", "content"],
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

    const content = args.content;
    if (typeof content !== "string") {
      throw new Error("Parameter 'content' must be a string.");
    }

    const filePath = await resolveSafePath(ctx.workspaceRoot, rawPath);
    const realRoot = await fs.realpath(ctx.workspaceRoot);
    const displayPath = path.relative(realRoot, filePath);

    let existed = false;
    let existingMode: number | undefined;
    try {
      const stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        throw new Error(`Cannot write file: path is a directory: ${rawPath}`);
      }
      if (!stat.isFile()) {
        throw new Error(
          `Cannot write file: path is not a regular file: ${rawPath}`,
        );
      }
      existed = true;
      existingMode = stat.mode;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }

    if (ctx.fileState) {
      if (existed && existingMode !== undefined) {
        const existingBuffer = await fs.readFile(filePath);
        ctx.fileState.assertFresh(
          filePath,
          hashBuffer(existingBuffer),
          displayPath,
        );
        ctx.fileState.recordBeforeWrite(filePath, displayPath, {
          existed: true,
          content: existingBuffer,
          mode: existingMode,
        });
      } else {
        ctx.fileState.recordBeforeWrite(filePath, displayPath, {
          existed: false,
        });
      }
    }

    await atomicWriteFile(filePath, content, existingMode);
    if (ctx.fileState) {
      ctx.fileState.recordAfterWrite(
        filePath,
        hashBuffer(Buffer.from(content, "utf8")),
      );
    }

    const action = existed ? "Overwrote" : "Created";
    const lines = countLines(content);
    const bytes = Buffer.byteLength(content, "utf8");

    return `${action} ${displayPath} (${lines} lines, ${bytes} bytes)`;
  },
};
