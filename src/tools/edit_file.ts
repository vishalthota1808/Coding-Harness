import fs from "node:fs/promises";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";
import { atomicWriteFile } from "./file_io.js";
import { hashBuffer } from "../file_state.js";

type EditOperation = {
  oldString: string;
  newString: string;
  replaceAll: boolean;
};

function parseEdits(rawEdits: unknown): EditOperation[] {
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    throw new Error("Parameter 'edits' must be a non-empty array.");
  }

  return rawEdits.map((item, idx) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Edit #${idx + 1} must be an object.`);
    }
    const obj = item as Record<string, unknown>;
    const oldString = obj.old_string;
    const newString = obj.new_string;
    const replaceAll = obj.replace_all ?? false;

    if (typeof oldString !== "string" || oldString.length === 0) {
      throw new Error(
        `Edit #${idx + 1}: 'old_string' must be a non-empty string.`,
      );
    }
    if (typeof newString !== "string") {
      throw new Error(`Edit #${idx + 1}: 'new_string' must be a string.`);
    }
    if (typeof replaceAll !== "boolean") {
      throw new Error(`Edit #${idx + 1}: 'replace_all' must be a boolean.`);
    }

    return { oldString, newString, replaceAll };
  });
}

function countOccurrences(
  text: string,
  needle: string,
): {
  count: number;
  firstIndex: number;
} {
  let count = 0;
  let firstIndex = -1;
  let pos = 0;

  while (true) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    if (firstIndex === -1) firstIndex = idx;
    count++;
    pos = idx + needle.length;
  }

  return { count, firstIndex };
}

export const editFileTool: Tool = {
  definition: {
    name: "edit_file",
    description:
      "Preferred tool for modifying existing files. Apply one or more exact search-and-replace edits to an existing text file atomically. Each old_string must match uniquely unless replace_all is true.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path to the file to edit.",
        },
        edits: {
          type: "array",
          description: "Ordered list of search-and-replace operations.",
          items: {
            type: "object",
            properties: {
              old_string: {
                type: "string",
                description: "Exact text to find (must be non-empty).",
              },
              new_string: {
                type: "string",
                description: "Replacement text (empty string deletes the match).",
              },
              replace_all: {
                type: "boolean",
                description:
                  "Replace all occurrences instead of requiring a unique match (default: false).",
              },
            },
            required: ["old_string", "new_string"],
            additionalProperties: false,
          },
        },
      },
      required: ["path", "edits"],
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

    const edits = parseEdits(args.edits);
    const filePath = await resolveSafePath(ctx.workspaceRoot, rawPath);
    const realRoot = await fs.realpath(ctx.workspaceRoot);
    const displayPath = path.relative(realRoot, filePath);

    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error(`Cannot edit non-regular file: ${displayPath}`);
    }

    const rawBuffer = await fs.readFile(filePath);
    if (rawBuffer.includes(0)) {
      throw new Error(`Cannot edit binary file: ${displayPath}`);
    }
    if (ctx.fileState) {
      ctx.fileState.assertFresh(filePath, hashBuffer(rawBuffer), displayPath);
    }

    const original = rawBuffer.toString("utf8");
    const hasCRLF = original.includes("\r\n");
    const normOriginal = hasCRLF ? original.replace(/\r\n/g, "\n") : original;
    let working = normOriginal;

    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i]!;
      const normOld = edit.oldString.replace(/\r\n/g, "\n");
      const normNew = edit.newString.replace(/\r\n/g, "\n");

      if (normOld === normNew) {
        throw new Error(
          `Edit #${i + 1}: 'old_string' and 'new_string' are identical (no-op).`,
        );
      }

      const { count, firstIndex } = countOccurrences(working, normOld);
      if (count === 0) {
        throw new Error(
          `Edit #${i + 1}: 'old_string' not found in ${displayPath}. Re-read the file or provide more context.`,
        );
      }
      if (count > 1 && !edit.replaceAll) {
        throw new Error(
          `Edit #${i + 1}: 'old_string' matched ${count} times in ${displayPath}. Provide more context or set replace_all: true.`,
        );
      }

      working = edit.replaceAll
        ? working.split(normOld).join(normNew)
        : working.slice(0, firstIndex) +
          normNew +
          working.slice(firstIndex + normOld.length);
    }

    const finalContent = hasCRLF ? working.replace(/\n/g, "\r\n") : working;
    if (ctx.fileState) {
      ctx.fileState.recordBeforeWrite(filePath, displayPath, {
        existed: true,
        content: rawBuffer,
        mode: stat.mode,
      });
    }
    await atomicWriteFile(filePath, finalContent, stat.mode);
    if (ctx.fileState) {
      ctx.fileState.recordAfterWrite(
        filePath,
        hashBuffer(Buffer.from(finalContent, "utf8")),
      );
    }

    return createTwoFilesPatch(
      `a/${displayPath}`,
      `b/${displayPath}`,
      normOriginal,
      working,
      "",
      "",
      { context: 3 },
    );
  },
};
