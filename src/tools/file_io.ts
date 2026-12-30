import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export async function atomicWriteFile(
  filePath: string,
  content: string | Buffer,
  mode?: number,
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true }); //creates all missing parent dirs and fails if one already exist..

  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`,
  ); // a temp file at the same location.

  try {
    await fs.writeFile(tmpPath, content, { flag: "wx" }); //writing with wx in which x ensures exclusive so fails if file already exist.

    if (mode !== undefined) {
      await fs.chmod(tmpPath, mode & 0o777); //mode is the existing permissions of the actual file so as OS umasks any new file we must also do it now by ourselves to nullify it.
    }

    await fs.rename(tmpPath, filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      await fs.unlink(tmpPath).catch(() => {}); //any error , just del temp file. 
    }
    throw err;
  }
}
