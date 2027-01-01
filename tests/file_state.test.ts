import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FileStateTracker } from "../src/file_state.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { readFileTool } from "../src/tools/read_file.js";
import { editFileTool } from "../src/tools/edit_file.js";
import { writeFileTool } from "../src/tools/write_file.js";

test("stale-read detection blocks unread and externally modified writes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "state-stale-"));
  const fileState = new FileStateTracker();
  const registry = new ToolRegistry();
  registry.register(readFileTool);
  registry.register(editFileTool);
  registry.register(writeFileTool);
  const ctx = { workspaceRoot: root, fileState };

  try {
    const appPath = path.join(root, "app.ts");
    const emptyPath = path.join(root, "empty.txt");
    await fs.writeFile(appPath, "const x = 1;\n");
    await fs.writeFile(emptyPath, "");

    // Unread edit_file and write_file overwrite rejected
    const unreadEdit = await registry.execute(
      {
        id: "1",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "1", new_string: "2" }],
        }),
      },
      ctx,
    );
    assert.equal(unreadEdit.is_error, true);
    assert.match(unreadEdit.content, /before reading/i);

    const unreadWrite = await registry.execute(
      {
        id: "2",
        name: "write_file",
        arguments: JSON.stringify({ path: "app.ts", content: "const x = 9;\n" }),
      },
      ctx,
    );
    assert.equal(unreadWrite.is_error, true);
    assert.match(unreadWrite.content, /before reading/i);

    // Read then two consecutive self-edits succeed
    const readRes = await registry.execute(
      { id: "3", name: "read_file", arguments: JSON.stringify({ path: "app.ts" }) },
      ctx,
    );
    assert.equal(readRes.is_error, false);

    const edit1 = await registry.execute(
      {
        id: "4",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "1", new_string: "2" }],
        }),
      },
      ctx,
    );
    assert.equal(edit1.is_error, false);

    const edit2 = await registry.execute(
      {
        id: "5",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "2", new_string: "3" }],
        }),
      },
      ctx,
    );
    assert.equal(edit2.is_error, false);

    // External edit invalidates freshness
    await fs.writeFile(appPath, "const x = 999;\n");
    const stale = await registry.execute(
      {
        id: "6",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "999", new_string: "1000" }],
        }),
      },
      ctx,
    );
    assert.equal(stale.is_error, true);
    assert.match(stale.content, /modified externally/i);

    // Reading an empty file records its hash so overwrite succeeds
    const readEmpty = await registry.execute(
      { id: "7", name: "read_file", arguments: JSON.stringify({ path: "empty.txt" }) },
      ctx,
    );
    assert.equal(readEmpty.is_error, false);
    const overwriteEmpty = await registry.execute(
      {
        id: "8",
        name: "write_file",
        arguments: JSON.stringify({ path: "empty.txt", content: "filled\n" }),
      },
      ctx,
    );
    assert.equal(overwriteEmpty.is_error, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("/undo reverts multi-file turn, survives empty turns, and aborts on conflicts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "state-undo-"));
  const fileState = new FileStateTracker();
  const registry = new ToolRegistry();
  registry.register(readFileTool);
  registry.register(editFileTool);
  registry.register(writeFileTool);
  const ctx = { workspaceRoot: root, fileState };

  try {
    const appPath = path.join(root, "app.ts");
    const newPath = path.join(root, "new.ts");
    await fs.writeFile(appPath, "const a = 1;\n");
    await fs.chmod(appPath, 0o755);

    // Turn 1: read, edit same file twice, create new file
    fileState.beginTurn();
    const r1 = await registry.execute(
      { id: "1", name: "read_file", arguments: JSON.stringify({ path: "app.ts" }) },
      ctx,
    );
    assert.equal(r1.is_error, false);
    const e1 = await registry.execute(
      {
        id: "2",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "1", new_string: "2" }],
        }),
      },
      ctx,
    );
    assert.equal(e1.is_error, false);
    const e2 = await registry.execute(
      {
        id: "3",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "2", new_string: "3" }],
        }),
      },
      ctx,
    );
    assert.equal(e2.is_error, false);
    const w1 = await registry.execute(
      {
        id: "4",
        name: "write_file",
        arguments: JSON.stringify({ path: "new.ts", content: "export {};\n" }),
      },
      ctx,
    );
    assert.equal(w1.is_error, false);
    fileState.commitTurn();

    // Turn 2: read-only turn must NOT wipe Turn 1's checkpoint
    fileState.beginTurn();
    const r2 = await registry.execute(
      { id: "5", name: "read_file", arguments: JSON.stringify({ path: "app.ts" }) },
      ctx,
    );
    assert.equal(r2.is_error, false);
    fileState.commitTurn();

    // External edit after Turn 1 causes /undo to abort without touching either file
    await fs.writeFile(appPath, "const a = 999;\n");
    await assert.rejects(() => fileState.undoLastTurn(), /Undo aborted/);
    assert.equal(await fs.readFile(appPath, "utf8"), "const a = 999;\n");
    assert.equal(await fs.readFile(newPath, "utf8"), "export {};\n");

    // Put disk back to Turn 1's end state and undo cleanly
    await fs.writeFile(appPath, "const a = 3;\n");
    const undone = await fileState.undoLastTurn();
    assert.deepEqual(undone.restored, ["app.ts"]);
    assert.deepEqual(undone.deleted, ["new.ts"]);
    assert.equal(await fs.readFile(appPath, "utf8"), "const a = 1;\n");
    assert.equal((await fs.stat(appPath)).mode & 0o777, 0o755);
    await assert.rejects(() => fs.access(newPath), { code: "ENOENT" });

    // Stale-read hash for restored app.ts matches disk (no re-read needed)
    const editAfterUndo = await registry.execute(
      {
        id: "6",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "1", new_string: "10" }],
        }),
      },
      ctx,
    );
    assert.equal(editAfterUndo.is_error, false);

    // Second undo throws nothing to undo
    await assert.rejects(() => fileState.undoLastTurn(), /Nothing to undo/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
