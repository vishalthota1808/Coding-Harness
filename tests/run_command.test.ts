import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../src/tools/registry.js";
import { runCommandTool } from "../src/tools/run_command.js";

function extractSpillPath(output: string): string {
  const match = output.match(/full log saved to ([^\s\]]+)/);
  assert.ok(match && match[1], `Expected spill log path in output:\n${output}`);
  return match[1];
}

test("run_command captures stdout, stderr, non-zero exit, and empty output", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-cmd-test-"));
  const registry = new ToolRegistry();
  registry.register(runCommandTool);

  try {
    const ok = await registry.execute(
      {
        id: "call_1",
        name: "run_command",
        arguments: JSON.stringify({
          command: "echo out-msg; echo err-msg >&2",
        }),
      },
      { workspaceRoot: root },
    );
    assert.equal(ok.is_error, false);
    assert.match(ok.content, /^Exit code: 0\n/);
    assert.match(ok.content, /out-msg/);
    assert.match(ok.content, /err-msg/);
    assert.doesNotMatch(ok.content, /full log saved to/);

    // Non-zero exit is normal ground truth (not a tool crash).
    const fail = await registry.execute(
      {
        id: "call_2",
        name: "run_command",
        arguments: JSON.stringify({ command: "echo boom >&2; exit 7" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(fail.is_error, false);
    assert.match(fail.content, /^Exit code: 7\n/);
    assert.match(fail.content, /boom/);

    const empty = await registry.execute(
      {
        id: "call_3",
        name: "run_command",
        arguments: JSON.stringify({ command: "true" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(empty.is_error, false);
    assert.equal(empty.content, "Exit code: 0\n(no output)");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("run_command validates command and cwd safely", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-cmd-val-"));
  const registry = new ToolRegistry();
  registry.register(runCommandTool);

  try {
    await fs.mkdir(path.join(root, "sub"), { recursive: true });
    await fs.writeFile(path.join(root, "file.txt"), "hi");

    const inSub = await registry.execute(
      {
        id: "call_1",
        name: "run_command",
        arguments: JSON.stringify({ command: "pwd", cwd: "sub" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(inSub.is_error, false);
    const realRoot = await fs.realpath(root);
    assert.match(inSub.content, new RegExp(path.join(realRoot, "sub")));

    const blank = await registry.execute(
      {
        id: "call_2",
        name: "run_command",
        arguments: JSON.stringify({ command: "   " }),
      },
      { workspaceRoot: root },
    );
    assert.equal(blank.is_error, true);

    const escaped = await registry.execute(
      {
        id: "call_3",
        name: "run_command",
        arguments: JSON.stringify({ command: "pwd", cwd: ".." }),
      },
      { workspaceRoot: root },
    );
    assert.equal(escaped.is_error, true);

    const fileAsCwd = await registry.execute(
      {
        id: "call_4",
        name: "run_command",
        arguments: JSON.stringify({ command: "pwd", cwd: "file.txt" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(fileAsCwd.is_error, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("run_command truncates noisy multi-line output with tail bias and spills full log", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-cmd-trunc-"));
  const registry = new ToolRegistry();
  registry.register(runCommandTool);
  let spillPath: string | null = null;

  try {
    // 500 short lines (~6 KB): under char cap, over 200-line cap.
    const res = await registry.execute(
      {
        id: "call_1",
        name: "run_command",
        arguments: JSON.stringify({
          command:
            "for i in $(seq 1 500); do echo \"LINE_$i\"; done; echo 'FINAL_SUMMARY: 1 failed'; exit 1",
        }),
      },
      { workspaceRoot: root },
    );
    assert.equal(res.is_error, false);
    assert.match(res.content, /^Exit code: 1\n/);
    assert.match(res.content, /LINE_1\n/);
    assert.doesNotMatch(res.content, /\nLINE_200\n/);
    assert.match(res.content, /FINAL_SUMMARY: 1 failed/);
    assert.match(res.content, /output truncated:/);

    spillPath = extractSpillPath(res.content);
    const fullLog = await fs.readFile(spillPath, "utf8");
    assert.match(fullLog, /LINE_1\n/);
    assert.match(fullLog, /LINE_200\n/);
    assert.match(fullLog, /FINAL_SUMMARY: 1 failed/);
  } finally {
    if (spillPath) await fs.rm(spillPath, { force: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("run_command truncates single huge line by chars and spills full log", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-cmd-huge-"));
  const registry = new ToolRegistry();
  registry.register(runCommandTool);
  let spillPath: string | null = null;

  try {
    const res = await registry.execute(
      {
        id: "call_1",
        name: "run_command",
        arguments: JSON.stringify({
          command:
            "node -e \"process.stdout.write('HEAD_MARK_' + 'x'.repeat(50000) + '_TAIL_MARK')\"",
        }),
      },
      { workspaceRoot: root },
    );
    assert.equal(res.is_error, false);
    assert.match(res.content, /^Exit code: 0\n/);
    assert.match(res.content, /HEAD_MARK_/);
    assert.match(res.content, /_TAIL_MARK$/);
    assert.ok(res.content.length < 21_000);

    spillPath = extractSpillPath(res.content);
    const fullLog = await fs.readFile(spillPath, "utf8");
    assert.equal(
      fullLog.length,
      "HEAD_MARK_".length + 50_000 + "_TAIL_MARK".length,
    );
    assert.ok(fullLog.startsWith("HEAD_MARK_"));
    assert.ok(fullLog.endsWith("_TAIL_MARK"));
  } finally {
    if (spillPath) await fs.rm(spillPath, { force: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("run_command does not hang on stdin", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-cmd-stdin-"));
  const registry = new ToolRegistry();
  registry.register(runCommandTool);

  try {
    const res = await registry.execute(
      {
        id: "call_1",
        name: "run_command",
        arguments: JSON.stringify({ command: "cat" }),
      },
      { workspaceRoot: root },
    );
    assert.equal(res.is_error, false);
    assert.equal(res.content, "Exit code: 0\n(no output)");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
