import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../src/tools/registry.js";
import { editFileTool } from "../src/tools/edit_file.js";

test("edit_file enforces uniqueness, atomicity, CRLF, and literal replacement", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "edit-test-"));
  const registry = new ToolRegistry();
  registry.register(editFileTool);
  const ctx = { workspaceRoot: root };

  try {
    const file = path.join(root, "app.ts");
    await fs.writeFile(file, "const a = 1;\nconst b = 2;\nconst c = a;\n");

    // Unique edit + diff output
    const ok = await registry.execute(
      {
        id: "1",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "const b = 2;", new_string: "const b = '$& $1 $$';" }],
        }),
      },
      ctx,
    );
    assert.equal(ok.is_error, false);
    assert.match(ok.content, /-const b = 2;/);
    assert.match(ok.content, /\+const b = '\$& \$1 \$\$';/);
    assert.equal(
      await fs.readFile(file, "utf8"),
      "const a = 1;\nconst b = '$& $1 $$';\nconst c = a;\n",
    );

    // 0 matches
    const missing = await registry.execute(
      {
        id: "2",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [{ old_string: "nope", new_string: "yes" }],
        }),
      },
      ctx,
    );
    assert.equal(missing.is_error, true);
    assert.match(missing.content, /not found/i);

    // Ambiguous match rejected, replace_all succeeds
    const dup = path.join(root, "dup.ts");
    await fs.writeFile(dup, "foo();\nbar();\nfoo();\n");
    const ambig = await registry.execute(
      {
        id: "3",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "dup.ts",
          edits: [{ old_string: "foo();", new_string: "baz();" }],
        }),
      },
      ctx,
    );
    assert.equal(ambig.is_error, true);
    assert.match(ambig.content, /matched 2 times/i);

    const replaceAll = await registry.execute(
      {
        id: "4",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "dup.ts",
          edits: [{ old_string: "foo();", new_string: "baz();", replace_all: true }],
        }),
      },
      ctx,
    );
    assert.equal(replaceAll.is_error, false);
    assert.equal(await fs.readFile(dup, "utf8"), "baz();\nbar();\nbaz();\n");

    // Multi-edit failure leaves disk untouched
    const multiFail = await registry.execute(
      {
        id: "5",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "app.ts",
          edits: [
            { old_string: "const a = 1;", new_string: "const a = 99;" },
            { old_string: "does_not_exist", new_string: "x" },
          ],
        }),
      },
      ctx,
    );
    assert.equal(multiFail.is_error, true);
    assert.match(await fs.readFile(file, "utf8"), /const a = 1;/);

    // CRLF preservation
    const crlf = path.join(root, "win.txt");
    await fs.writeFile(crlf, "one\r\ntwo\r\nthree\r\n");
    const crlfRes = await registry.execute(
      {
        id: "6",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "win.txt",
          edits: [{ old_string: "one\ntwo", new_string: "ONE\nTWO" }],
        }),
      },
      ctx,
    );
    assert.equal(crlfRes.is_error, false);
    assert.equal(await fs.readFile(crlf, "utf8"), "ONE\r\nTWO\r\nthree\r\n");

    // Binary file rejected
    const bin = path.join(root, "bin.dat");
    await fs.writeFile(bin, Buffer.from([0x89, 0x50, 0x00, 0x47]));
    const binRes = await registry.execute(
      {
        id: "7",
        name: "edit_file",
        arguments: JSON.stringify({
          path: "bin.dat",
          edits: [{ old_string: "a", new_string: "b" }],
        }),
      },
      ctx,
    );
    assert.equal(binRes.is_error, true);
    assert.match(binRes.content, /binary/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
