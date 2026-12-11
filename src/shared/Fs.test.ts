import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Fs } from "./Fs";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pim-fs-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Fs.readJsonOrEmpty", () => {
  test("returns the fallback when the file does not exist", async () => {
    await expect(
      Fs.readJsonOrEmpty(join(dir, "missing.json"), { ok: true })
    ).resolves.toEqual({ ok: true });
  });

  test("parses an existing JSON file", async () => {
    const file = join(dir, "present.json");
    await writeFile(file, '{"a":1}');
    await expect(Fs.readJsonOrEmpty(file, {})).resolves.toEqual({ a: 1 });
  });

  test("reports the path when the file is not valid JSON", async () => {
    const file = join(dir, "broken.json");
    await writeFile(file, "{nope");
    await expect(Fs.readJsonOrEmpty(file, {})).rejects.toThrow(
      `Failed to parse ${file}`
    );
  });
});
