import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import type { Tool } from "./registry.js";
import type { ToolExecutionContext } from "../types.js";
import { resolveSafePath } from "../workspace.js";

const HEAD_MAX_CHARS = 4_000;
const TAIL_MAX_CHARS = 16_000;
const TOTAL_MAX_CHARS = HEAD_MAX_CHARS + TAIL_MAX_CHARS;

const HEAD_MAX_LINES = 40;
const TAIL_MAX_LINES = 160;
const TOTAL_MAX_LINES = HEAD_MAX_LINES + TAIL_MAX_LINES;

const SECRET_ENV_PATTERN =
  /(^|_)(API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL)S?(_|$)/i;

function buildSafeEnv(): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SECRET_ENV_PATTERN.test(key)) continue;
    safeEnv[key] = value;
  }

  // Non-interactive defaults so git/pagers/test runners don't block or spam ANSI codes.
  safeEnv.CI = "true";
  safeEnv.PAGER = "cat";
  safeEnv.GIT_PAGER = "cat";
  safeEnv.GIT_TERMINAL_PROMPT = "0";
  safeEnv.NO_COLOR = "1";

  return safeEnv;
}
//adding timeout to child processes
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 300_000;
const KILL_GRACE_MS = 1_000; //grace time which allows tools to gracefully exit;

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal); //this ensures to kill all the child process linked to it, and leaves nothing of this group
  } catch (err) {
    // ESRCH means the process group already exited — safe to ignore.
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
      throw err;
    }
  }
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++; //charcode for \n is 10.
  }
  return count;
}

function splitLogicalLines(text: string): string[] { //It ensures to split logically instead of just \n. saves trailing \n.
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized.length === 0 ? [] : normalized.split("\n");
}

function takeHead(text: string): string {
  const lines = splitLogicalLines(text);
  if (lines.length <= HEAD_MAX_LINES) return text;
  return lines.slice(0, HEAD_MAX_LINES).join("\n");
}

function takeTail(text: string): string {
  const lines = splitLogicalLines(text);
  if (lines.length <= TAIL_MAX_LINES) return text;
  return lines.slice(-TAIL_MAX_LINES).join("\n");
}

class OutputCollector {
    //these 3 belongs to the in memory ram.
  private raw = ""; //whole text if under cap
  private head = ""; //captures head if overcap,
  private tail = ""; //captures tail if overcap


    //below are /tmp related when overcap
  private spilled = false; //boolean to switch to a /tmp when overcapped
  private spillPath: string | null = null; //path of the temp file
  private spillStream: fs.WriteStream | null = null;
  private spillError: string | null = null;

  private drainPending = false;

  private lastEndedWithNewline = true;
  private newlineCount = 0;
  totalChars = 0;

  constructor(private readonly onBackpressure: (paused: boolean) => void) {}

  push(chunk: string): void {
    if (chunk.length === 0) return;

    this.totalChars += chunk.length;
    this.newlineCount += countNewlines(chunk);
    this.lastEndedWithNewline = chunk.endsWith("\n");

    if (!this.spilled) { //if it is under cap
      if (
        this.totalChars <= TOTAL_MAX_CHARS &&
        this.newlineCount <= TOTAL_MAX_LINES
      ) {
        this.raw += chunk;
        return;
      }

      // Transition from small in-memory buffer to bounded head/tail + lazy /tmp spill.
      this.spilled = true;
      const initial = this.raw + chunk;
      this.raw = "";
      this.openSpillStream();
      this.writeToSpill(initial);
      this.appendHead(initial);
      this.appendTail(initial);
      return;
    }
    
    //if already spilled...
    this.writeToSpill(chunk); 
    this.appendHead(chunk);
    this.appendTail(chunk);
  }

  private appendHead(chunk: string): void {
    if (this.head.length >= HEAD_MAX_CHARS) return;
    this.head += chunk.slice(0, HEAD_MAX_CHARS - this.head.length);
  }

  private appendTail(chunk: string): void {
    if (chunk.length >= TAIL_MAX_CHARS) {
      this.tail = chunk.slice(-TAIL_MAX_CHARS);
      return;
    }
    const combined = this.tail + chunk;
    this.tail =
      combined.length > TAIL_MAX_CHARS
        ? combined.slice(-TAIL_MAX_CHARS)
        : combined;
  }

  private openSpillStream(): void {
    const filename = `harness-cmd-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.log`;
    this.spillPath = path.join(os.tmpdir(), filename);

    const stream = fs.createWriteStream(this.spillPath, {
      flags: "wx",
      encoding: "utf8",
    });

    stream.on("error", (err) => {
      this.spillError = err.message;
      this.spillStream = null;
      // Never leave child stdout/stderr paused if disk writes fail while waiting for drain.
      if (this.drainPending) {
        this.drainPending = false;
        this.onBackpressure(false);
      }
    });
    //here drainPending is the boolean which means did we pause stdout/stderr. and waiting for drain to unpause them
    stream.on("drain", () => { 
      if (this.drainPending) {
        this.drainPending = false;
        this.onBackpressure(false);
      }
    });

    this.spillStream = stream;
  }

  private writeToSpill(chunk: string): void {
    if (!this.spillStream) return;
    const ok = this.spillStream.write(chunk);
    if (!ok && !this.drainPending) { //!ok means buffer is full and needs to be drained. Os automatically calls drain to free up.
      this.drainPending = true;
      this.onBackpressure(true);
    }
  }

  getTotalLines(): number {
    if (this.totalChars === 0) return 0;
    return this.newlineCount + (this.lastEndedWithNewline ? 0 : 1);
  }

  abort(): void {
    if (this.spillStream) {
      const stream = this.spillStream;
      this.spillStream = null;
      stream.destroy();
    }
  }

  async finish(): Promise<string> {
    // Handle exact boundary case: 200 newlines + 1 trailing line without '\n' = 201 lines.
    if (!this.spilled && this.getTotalLines() > TOTAL_MAX_LINES) { //if not spilled but needs to be spilled
      this.spilled = true;
      const initial = this.raw;
      this.raw = "";
      this.openSpillStream();
      this.writeToSpill(initial);
      this.appendHead(initial);
      this.appendTail(initial);
    }

    if (this.spillStream) { //if already spilled , close it.
      const stream = this.spillStream;
      this.spillStream = null;
      await new Promise<void>((resolve) => {
        stream.once("finish", () => resolve());
        stream.once("error", () => resolve());
        stream.end();
      });
    }

    if (this.totalChars === 0) {
      return "(no output)";
    }

    if (!this.spilled) {
      return this.raw;
    }

    const head = takeHead(this.head);
    const tail = takeTail(this.tail);
    const spillNote =
      this.spillError !== null
        ? `failed to write full log: ${this.spillError}`
        : `full log saved to ${this.spillPath}`;

    return [
      head,
      "",
      `... [output truncated: showed head + tail of ${this.totalChars} chars / ${this.getTotalLines()} lines; ${spillNote}] ...`,
      "",
      tail,
    ].join("\n");
  }
}

export const runCommandTool: Tool = {
  definition: {
    name: "run_command",
    description:
      "Execute a shell command using bash (non-interactive, stateless per call) inside the workspace to run tests, linters, typechecks, or builds. Large output is head+tail truncated (tail-biased) with the full log saved to a temp file in /tmp (inspect that path with run_command, since read_file/search_text stay inside the workspace).",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The bash command string to execute.",
        },
        cwd: {
          type: "string",
          description:
            "Optional relative directory inside the workspace to run the command in (defaults to '.').",
        },
        timeout_ms: {
          type: "integer",
          description:
            "Optional timeout in milliseconds (default 30000, max 300000).",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },

  async execute(
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ): Promise<string> {
    const command = args.command;
    if (typeof command !== "string" || command.trim().length === 0) {
      throw new Error("Parameter 'command' must be a non-empty string.");
    }
    if (command.includes("\0")) {
      throw new Error("Parameter 'command' must not contain null bytes.");
    }

    const rawCwd = args.cwd ?? ".";
    if (typeof rawCwd !== "string") {
      throw new Error("Parameter 'cwd' must be a string.");
    }

    const resolvedCwd = await resolveSafePath(ctx.workspaceRoot, rawCwd);
    const cwdStat = await fsp.stat(resolvedCwd);
    if (!cwdStat.isDirectory()) {
      throw new Error(`Working directory is not a directory: ${rawCwd}`);
    }

    const rawTimeout = args.timeout_ms ?? DEFAULT_TIMEOUT_MS;
    if (
      typeof rawTimeout !== "number" ||
      !Number.isInteger(rawTimeout) ||
      rawTimeout <= 0 ||
      rawTimeout > MAX_TIMEOUT_MS
    ) {
      throw new Error(
        `Parameter 'timeout_ms' must be an integer between 1 and ${MAX_TIMEOUT_MS}.`,
      );
    }

    if (ctx.signal?.aborted) {
      throw new Error("Command aborted before execution.");
    }

    return await new Promise<string>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let killStarted = false;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let killTimer: NodeJS.Timeout | null = null;

      const child = spawn("bash", ["-c", command], {
        cwd: resolvedCwd,
        env: buildSafeEnv(),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const killProcessGroup = (): void => {
        if (killStarted || child.pid === undefined) return;
        killStarted = true;
        const pid = child.pid;
        signalProcessGroup(pid, "SIGTERM");
        killTimer = setTimeout(() => {
          signalProcessGroup(pid, "SIGKILL");
        }, KILL_GRACE_MS);
      }; //wait for the grace period of signaling using SIGTERM, then SIGKILL

      const onAbort = (): void => {
        aborted = true;
        killProcessGroup();
      };

      const cleanup = (): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = null;
        }
        if (ctx.signal) {
          ctx.signal.removeEventListener("abort", onAbort);
        }
      };

      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessGroup();
      }, rawTimeout);

      if (ctx.signal) {
        ctx.signal.addEventListener("abort", onAbort, { once: true });
      }

      const collector = new OutputCollector((paused) => {
        if (paused) {
          child.stdout.pause();
          child.stderr.pause();
        } else {
          child.stdout.resume();
          child.stderr.resume();
        }
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        collector.push(chunk);
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        collector.push(chunk);
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        collector.abort();
        reject(new Error(`Failed to execute command: ${err.message}`));
      });

      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        cleanup();

        void collector.finish().then((body) => {
          let header: string;
          if (timedOut) {
            header = `Exit code: null (timed out after ${rawTimeout}ms)`;
          } else if (aborted) {
            header = "Exit code: null (aborted)";
          } else if (signal !== null) {
            header = `Exit code: null (killed by signal ${signal})`;
          } else {
            header = `Exit code: ${code ?? "unknown"}`;
          }
          resolve(`${header}\n${body}`);
        }, reject);
      });
    });
  },
};