import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../src/tools/registry.js";
import { listFilesTool } from "../src/tools/list_files.js";
import { searchTextTool } from "../src/tools/search_text.js";
import { readFileTool } from "../src/tools/read_file.js";

test("registry returns is_error for unknown tool and invalid JSON", async () => {
  const registry = new ToolRegistry();
  registry.register(listFilesTool);
  const ctx = { workspaceRoot: process.cwd() };

  const unknown = await registry.execute(
    { id: "call_1", name: "does_not_exist", arguments: "{}" },
    ctx,
  );
  assert.equal(unknown.tool_call_id, "call_1");
  assert.equal(unknown.is_error, true);

  const badJson = await registry.execute(
    { id: "call_2", name: "list_files", arguments: "{broken" },
    ctx,
  );
  assert.equal(badJson.tool_call_id, "call_2");
  assert.equal(badJson.is_error, true);
});

test("list_files returns project files and skips node_modules", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "list-test-"));
  const registry = new ToolRegistry();
  registry.register(listFilesTool);

  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "node_modules/pkg"), { recursive: true });
    await fs.writeFile(path.join(root, "src/app.ts"), "export {};");
    await fs.writeFile(path.join(root, "node_modules/pkg/skip.js"), "");

    const res = await registry.execute(
      { id: "call_1", name: "list_files", arguments: "{}" },
      { workspaceRoot: root },
    );

    assert.equal(res.is_error, false);
    assert.match(res.content, /src\/app\.ts/);
    assert.doesNotMatch(res.content, /node_modules/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("search_text finds matches and handles no-match cleanly", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "search-test-"));
  const registry = new ToolRegistry();
  registry.register(searchTextTool);

  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src/app.ts"),
      "const a = 1;\nconst target = 42;\n",
    );

    const found = await registry.execute(
      {
        id: "call_1",
        name: "search_text",
        arguments: JSON.stringify({ query: "const target" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(found.is_error, false);
    assert.match(found.content, /src\/app\.ts:2:.*const target = 42;/);

    const missing = await registry.execute(
      {
        id: "call_2",
        name: "search_text",
        arguments: JSON.stringify({ query: "not_in_repo" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(missing.is_error, false);
    assert.equal(missing.content, "(no matches found)");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("read_file handles line ranges and hostile files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "read-test-"));
  const registry = new ToolRegistry();
  registry.register(readFileTool);
  const ctx = { workspaceRoot: root };

  try {
    await fs.writeFile(path.join(root, "small.ts"), "line1\nline2\nline3\n");
    await fs.writeFile(
      path.join(root, "bin.dat"),
      Buffer.from([0x89, 0x50, 0x00, 0x47]),
    );
    await fs.writeFile(
      path.join(root, "huge.log"),
      Array.from({ length: 500 }, (_, i) => `log line ${i + 1}`).join("\n"),
    );
    await fs.writeFile(path.join(root, "minified.js"), "a".repeat(400_000));

    // Line range
    const range = await registry.execute(
      {
        id: "call_1",
        name: "read_file",
        arguments: JSON.stringify({
          path: "small.ts",
          start_line: 2,
          end_line: 2,
        }),
      },
      ctx,
    );
    assert.equal(range.is_error, false);
    assert.equal(range.content, "2: line2");

    // Binary file
    const bin = await registry.execute(
      {
        id: "call_2",
        name: "read_file",
        arguments: JSON.stringify({ path: "bin.dat" }),
      },
      ctx,
    );
    assert.equal(bin.is_error, true);
    assert.match(bin.content, /binary/i);

    // Huge log (line cap)
    const huge = await registry.execute(
      {
        id: "call_3",
        name: "read_file",
        arguments: JSON.stringify({ path: "huge.log" }),
      },
      ctx,
    );
    assert.equal(huge.is_error, false);
    assert.match(huge.content, /truncated at 200 lines/);

    // 1-line 400k-char minified file (char cap)
    const mini = await registry.execute(
      {
        id: "call_4",
        name: "read_file",
        arguments: JSON.stringify({ path: "minified.js" }),
      },
      ctx,
    );
    assert.equal(mini.is_error, false);
    assert.match(mini.content, /truncated at 20000 characters/);
    assert.ok(mini.content.length < 21_000);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
