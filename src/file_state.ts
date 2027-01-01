import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { atomicWriteFile } from "./tools/file_io.js";

export type FileBackup =
  | {
      existed: true;
      content: Buffer;
      mode: number;
    }
  | {
      existed: false;
    };

type PendingEntry = {
  displayPath: string;
  before: FileBackup;
  afterHash: string | null;
};

type CommittedEntry = {
  displayPath: string;
  before: FileBackup;
  afterHash: string;
};

export type UndoResult = {
  restored: string[];
  deleted: string[];
};

export function hashBuffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function hashFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export class FileStateTracker {
  private readHashes = new Map<string, string>();
  private lastCheckpoint: Map<string, CommittedEntry> | null = null;
  private pendingCheckpoint: Map<string, PendingEntry> | null = null;

  recordRead(filePath: string, hash: string): void {
    this.readHashes.set(filePath, hash);
  }

  assertFresh(filePath: string, currentHash: string, displayPath: string): void {
    const knownHash = this.readHashes.get(filePath);
    if (knownHash === undefined) {
      throw new Error(
        `Cannot modify ${displayPath} before reading it. Call read_file first.`,
      );
    }
    if (knownHash !== currentHash) {
      throw new Error(
        `File ${displayPath} was modified externally since it was last read. Call read_file again before modifying.`,
      );
    }
  }

  beginTurn(): void {
    this.pendingCheckpoint = new Map();
  }

  recordBeforeWrite(
    filePath: string,
    displayPath: string,
    before: FileBackup,
  ): void {
    if (!this.pendingCheckpoint || this.pendingCheckpoint.has(filePath)) {
      return;
    }
    this.pendingCheckpoint.set(filePath, {
      displayPath,
      before,
      afterHash: null,
    });
  }

  recordAfterWrite(filePath: string, newHash: string): void {
    this.readHashes.set(filePath, newHash);
    const entry = this.pendingCheckpoint?.get(filePath);
    if (entry) {
      entry.afterHash = newHash;
    }
  }

  commitTurn(): void {
    if (this.pendingCheckpoint && this.pendingCheckpoint.size > 0) {
      const committed = new Map<string, CommittedEntry>();
      for (const [filePath, entry] of this.pendingCheckpoint) {
        if (entry.afterHash !== null) {
          committed.set(filePath, {
            displayPath: entry.displayPath,
            before: entry.before,
            afterHash: entry.afterHash,
          });
        }
      }
      if (committed.size > 0) {
        this.lastCheckpoint = committed;
      }
    }
    this.pendingCheckpoint = null;
  }

  async undoLastTurn(): Promise<UndoResult> {
    if (!this.lastCheckpoint || this.lastCheckpoint.size === 0) {
      throw new Error("Nothing to undo.");
    }

    // 1. Verify every file still matches afterHash before touching disk
    const conflicts: string[] = [];
    for (const [filePath, entry] of this.lastCheckpoint) {
      try {
        const currentHash = await hashFile(filePath);
        if (currentHash !== entry.afterHash) {
          conflicts.push(`${entry.displayPath} (modified externally)`);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          conflicts.push(`${entry.displayPath} (deleted externally)`);
        } else {
          throw err;
        }
      }
    }

    if (conflicts.length > 0) {
      throw new Error(
        `Undo aborted — files changed after the last turn: ${conflicts.join(", ")}`,
      );
    }

    // 2. Restore modified files and delete newly created files
    const restored: string[] = [];
    const deleted: string[] = [];

    for (const [filePath, entry] of this.lastCheckpoint) {
      if (entry.before.existed) {
        await atomicWriteFile(filePath, entry.before.content, entry.before.mode);
        this.readHashes.set(filePath, hashBuffer(entry.before.content));
        restored.push(entry.displayPath);
      } else {
        try {
          await fs.unlink(filePath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
          }
        }
        this.readHashes.delete(filePath);
        deleted.push(entry.displayPath);
      }
    }

    this.lastCheckpoint = null;
    return { restored, deleted };
  }
}
