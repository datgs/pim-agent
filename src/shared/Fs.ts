import { chmod, mkdir, readFile, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";

export class Fs {
  public static async readJsonOrEmpty<T>(
    filePath: string,
    fallback: T
  ): Promise<T> {
    try {
      // node:fs, not Bun.file().json(): on Windows the latter never settles
      // for a missing file inside Pi, so startup exits silently with code 0.
      return JSON.parse(await readFile(filePath, "utf8")) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return fallback;
      }
      throw new Error(`Failed to parse ${filePath}: ${(err as Error).message}`);
    }
  }

  public static async writeAtomic(
    filePath: string,
    data: string,
    mode?: number
  ): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    await Bun.write(tmp, data);
    const resolvedMode = mode ?? (await Fs.existingMode(filePath));
    if (resolvedMode !== undefined) {
      await chmod(tmp, resolvedMode);
    }
    await rename(tmp, filePath);
  }

  private static async existingMode(
    filePath: string
  ): Promise<number | undefined> {
    try {
      return (await stat(filePath)).mode & 0o777;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw err;
    }
  }
}
