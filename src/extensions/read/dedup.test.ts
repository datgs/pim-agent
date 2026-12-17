import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReadCoverage } from "../../shared/ReadCoverage";
import { makeStub, MIN_SAVINGS_BYTES, recordRead, tryDedup } from "./dedup";

let dir: string;
let file: string;

function writeLines(count: number): void {
  const lines = Array.from(
    { length: count },
    (_, i) => `line ${i + 1} padding padding padding padding`
  );
  writeFileSync(file, lines.join("\n"));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dedup-test-"));
  file = join(dir, "sample.ts");
  writeLines(300);
  ReadCoverage.clear();
  ReadCoverage.drainStats();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  ReadCoverage.clear();
});

describe("tryDedup", () => {
  test("returns a stub when the range is fully covered", () => {
    recordRead(file, 1, 300, 300, 20000);
    const stub = tryDedup(file, 50, 150);
    expect(stub).toBeDefined();
    expect(stub).toContain("[already read]");
    expect(stub).toContain(file);
    expect(stub).toContain("50-150");
  });

  test("returns undefined when nothing was recorded", () => {
    expect(tryDedup(file, 1, 100)).toBeUndefined();
  });

  test("returns undefined on partial overlap", () => {
    recordRead(file, 1, 100, 300, 20000);
    expect(tryDedup(file, 50, 150)).toBeUndefined();
  });

  test("returns undefined when the file changed on disk after recording", () => {
    recordRead(file, 1, 300, 300, 20000);
    writeLines(310);
    expect(tryDedup(file, 1, 100)).toBeUndefined();
  });

  test("returns undefined when estimated savings are under the gate", () => {
    // 300 lines, tiny body — bytesPerLine too small to clear MIN_SAVINGS_BYTES
    recordRead(file, 1, 300, 300, 900);
    expect(tryDedup(file, 1, 100)).toBeUndefined();
  });

  test("stub text rules out refresh re-reads but allows out-of-range reads", () => {
    const stub = makeStub("/x/y.ts", 10, 80);
    expect(stub).toContain("guaranteed identical");
    expect(stub).toContain("outside this range");
  });

  test("hit accumulates stats with the stub cost subtracted", () => {
    recordRead(file, 1, 300, 300, 20000);
    const before = ReadCoverage.drainStats();
    expect(before.hits).toBe(0);
    const stub = tryDedup(file, 1, 300);
    expect(stub).toBeDefined();
    const stats = ReadCoverage.drainStats();
    expect(stats.hits).toBe(1);
    expect(stats.bytesSaved).toBeGreaterThan(
      MIN_SAVINGS_BYTES - (stub?.length ?? 0)
    );
  });
});
