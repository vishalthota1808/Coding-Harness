import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveSafePath } from "../src/workspace.js";

test("resolveSafePath", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ws-test-"));
  const root = path.join(base, "app");
  const secret = path.join(base, "app-secret");

  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(secret, { recursive: true });
    await fs.writeFile(path.join(root, "src/index.ts"), "");
    await fs.writeFile(path.join(secret, "key.txt"), "secret");
    await fs.symlink(
      path.join(secret, "key.txt"),
      path.join(root, "leak.txt"),
    );
    await fs.symlink(
      path.join(secret, "missing.txt"),
      path.join(root, "dangling.txt"),
    );

    const realRoot = await fs.realpath(root);

    // Allowed
    assert.equal(await resolveSafePath(root, "."), realRoot);
    assert.equal(
      await resolveSafePath(root, "src/index.ts"),
      path.join(realRoot, "src/index.ts"),
    );
    assert.equal(
      await resolveSafePath(root, "new/file.ts"),
      path.join(realRoot, "new/file.ts"),
    );

    // Blocked
    await assert.rejects(() => resolveSafePath(root, "../../etc/passwd"));
    await assert.rejects(() => resolveSafePath(root, "/etc/hosts"));
    await assert.rejects(() => resolveSafePath(root, "../app-secret/key.txt"));
    await assert.rejects(() => resolveSafePath(root, "leak.txt"));
    await assert.rejects(() => resolveSafePath(root, "../outside/new.ts"));
    await assert.rejects(() => resolveSafePath(root, "src/a.ts\0.txt"));
    await assert.rejects(() => resolveSafePath(root, "dangling.txt"), /dangling symlink/);
    await assert.rejects(() => resolveSafePath(root, "dangling.txt/child.ts"), /dangling symlink/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
