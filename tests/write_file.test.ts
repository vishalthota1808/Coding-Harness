import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../src/tools/registry.js";
import { writeFileTool } from "../src/tools/write_file.js";

test("write_file creates, overwrites, preserves mode, and enforces safety", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "write-test-"));
  const root = path.join(base, "app");
  const registry = new ToolRegistry();
  registry.register(writeFileTool);
  const ctx = { workspaceRoot: root };

  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.symlink(
      path.join(base, "missing-outside.txt"),
      path.join(root, "dangling.txt"),
    );

    // Creates nested file with missing parent dirs
    const created = await registry.execute(
      {
        id: "1",
        name: "write_file",
        arguments: JSON.stringify({ path: "a/b/c.txt", content: "hello\nworld\n" }),
      },
      ctx,
    );
    assert.equal(created.is_error, false);
    assert.match(created.content, /Created a\/b\/c\.txt \(2 lines, 12 bytes\)/);
    assert.equal(await fs.readFile(path.join(root, "a/b/c.txt"), "utf8"), "hello\nworld\n");
    assert.deepEqual(await fs.readdir(path.join(root, "a/b")), ["c.txt"]);

    // Overwrites and preserves executable mode
    const scriptPath = path.join(root, "run.sh");
    await fs.writeFile(scriptPath, "#!/bin/sh\necho old\n");
    await fs.chmod(scriptPath, 0o755);

    const overwrote = await registry.execute(
      {
        id: "2",
        name: "write_file",
        arguments: JSON.stringify({ path: "run.sh", content: "#!/bin/sh\necho new\n" }),
      },
      ctx,
    );
    assert.equal(overwrote.is_error, false);
    assert.match(overwrote.content, /Overwrote run\.sh/);
    assert.equal((await fs.stat(scriptPath)).mode & 0o777, 0o755);

    // Empty string is valid
    const empty = await registry.execute(
      {
        id: "3",
        name: "write_file",
        arguments: JSON.stringify({ path: ".gitkeep", content: "" }),
      },
      ctx,
    );
    assert.equal(empty.is_error, false);
    assert.match(empty.content, /Created \.gitkeep \(0 lines, 0 bytes\)/);
    assert.equal(await fs.readFile(path.join(root, ".gitkeep"), "utf8"), "");

    // Rejects non-string content, directory target, traversal, dangling symlink
    const badContent = await registry.execute(
      {
        id: "4",
        name: "write_file",
        arguments: JSON.stringify({ path: "x.txt", content: 123 }),
      },
      ctx,
    );
    assert.equal(badContent.is_error, true);

    const dirTarget = await registry.execute(
      {
        id: "5",
        name: "write_file",
        arguments: JSON.stringify({ path: "src", content: "nope" }),
      },
      ctx,
    );
    assert.equal(dirTarget.is_error, true);
    assert.match(dirTarget.content, /directory/i);

    const traversal = await registry.execute(
      {
        id: "6",
        name: "write_file",
        arguments: JSON.stringify({ path: "../escape.txt", content: "nope" }),
      },
      ctx,
    );
    assert.equal(traversal.is_error, true);

    const dangling = await registry.execute(
      {
        id: "7",
        name: "write_file",
        arguments: JSON.stringify({ path: "dangling.txt", content: "nope" }),
      },
      ctx,
    );
    assert.equal(dangling.is_error, true);
    assert.match(dangling.content, /dangling symlink/i);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
