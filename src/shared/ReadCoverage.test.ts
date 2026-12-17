import { beforeEach, describe, expect, test } from "bun:test";
import { ReadCoverage } from "./ReadCoverage";

const FILE = "/repo/src/foo.ts";
const MTIME = 1000;
const SIZE = 5000;
const HASH = "hash-v1";

function recordFile(
  visibleStart: number,
  visibleEnd: number,
  totalLines = 200
): void {
  ReadCoverage.record(
    FILE,
    visibleStart,
    visibleEnd,
    totalLines,
    4000,
    MTIME,
    SIZE,
    HASH
  );
}

beforeEach(() => {
  ReadCoverage.clear();
  ReadCoverage.drainStats();
});

describe("lookup containment", () => {
  test("misses when nothing was recorded", () => {
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });

  test("hits when the request is fully inside a recorded range", () => {
    recordFile(1, 100);
    const hit = ReadCoverage.lookup(
      FILE,
      { start: 20, end: 60 },
      MTIME,
      SIZE,
      HASH
    );
    expect(hit).toBeDefined();
    expect(hit?.coveredStart).toBe(20);
    expect(hit?.coveredEnd).toBe(60);
  });

  test("hits an identical repeated range", () => {
    recordFile(1, 100);
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 100 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });

  test("misses on partial overlap at the start", () => {
    recordFile(20, 100);
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });

  test("misses on partial overlap at the end", () => {
    recordFile(1, 50);
    expect(
      ReadCoverage.lookup(FILE, { start: 40, end: 90 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });

  test("hits when merged adjacent intervals jointly contain the request", () => {
    recordFile(1, 50);
    ReadCoverage.record(FILE, 51, 100, 200, 4000, MTIME, SIZE, HASH);
    expect(
      ReadCoverage.lookup(FILE, { start: 30, end: 80 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });

  test("hits when overlapping recorded intervals merge to contain the request", () => {
    recordFile(1, 60);
    ReadCoverage.record(FILE, 40, 100, 200, 4000, MTIME, SIZE, HASH);
    expect(
      ReadCoverage.lookup(FILE, { start: 30, end: 80 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });

  test("misses when a gap between intervals breaks containment", () => {
    recordFile(1, 40);
    ReadCoverage.record(FILE, 50, 100, 200, 4000, MTIME, SIZE, HASH);
    expect(
      ReadCoverage.lookup(FILE, { start: 30, end: 60 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });
});

describe("open-ended requests", () => {
  test("hits an open-ended read when coverage reaches totalLines", () => {
    recordFile(1, 200);
    expect(
      ReadCoverage.lookup(FILE, { start: 1 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });

  test("misses an open-ended read when coverage stops short of totalLines", () => {
    recordFile(1, 150);
    expect(
      ReadCoverage.lookup(FILE, { start: 1 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });

  test("hits an open-ended read starting mid-file when the tail is covered", () => {
    recordFile(100, 200);
    expect(
      ReadCoverage.lookup(FILE, { start: 120 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });

  test("clamps a bounded end beyond totalLines and still hits", () => {
    recordFile(1, 200);
    expect(
      ReadCoverage.lookup(FILE, { start: 50, end: 99999 }, MTIME, SIZE, HASH)
    ).toBeDefined();
  });
});

describe("fingerprint invalidation", () => {
  test("hits even when mtime and size changed but the hash is identical", () => {
    recordFile(1, 100);
    // identity is the hash, not the stat — same bytes are a valid hit
    // regardless of how the file metadata shifted
    expect(
      ReadCoverage.lookup(
        FILE,
        { start: 1, end: 50 },
        MTIME + 1,
        SIZE + 1,
        HASH
      )
    ).toBeDefined();
  });

  test("misses and drops coverage when the hash differs", () => {
    recordFile(1, 100);
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, "hash-v2")
    ).toBeUndefined();
    // dropped: even the original hash no longer hits
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });

  test("record on a changed fingerprint resets coverage to the new version", () => {
    recordFile(1, 100);
    // file changed, new read only covered lines 1-10 of the new version
    ReadCoverage.record(
      FILE,
      1,
      10,
      210,
      4200,
      MTIME + 5,
      SIZE + 100,
      "hash-v2"
    );
    // old coverage must not leak into the new version
    expect(
      ReadCoverage.lookup(
        FILE,
        { start: 50, end: 80 },
        MTIME + 5,
        SIZE + 100,
        "hash-v2"
      )
    ).toBeUndefined();
    expect(
      ReadCoverage.lookup(
        FILE,
        { start: 1, end: 10 },
        MTIME + 5,
        SIZE + 100,
        "hash-v2"
      )
    ).toBeDefined();
  });
});

describe("invalidate and clear", () => {
  test("invalidate drops only the target file", () => {
    recordFile(1, 100);
    ReadCoverage.record("/repo/other.ts", 1, 100, 200, 4000, MTIME, SIZE, HASH);
    ReadCoverage.invalidate(FILE);
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
    expect(
      ReadCoverage.lookup(
        "/repo/other.ts",
        { start: 1, end: 50 },
        MTIME,
        SIZE,
        HASH
      )
    ).toBeDefined();
  });

  test("clear drops everything", () => {
    recordFile(1, 100);
    ReadCoverage.clear();
    expect(
      ReadCoverage.lookup(FILE, { start: 1, end: 50 }, MTIME, SIZE, HASH)
    ).toBeUndefined();
  });
});

describe("stats", () => {
  test("counts reads, hits and bytes saved, then drains", () => {
    recordFile(1, 100);
    const before = ReadCoverage.drainStats();
    const readsBefore = before.reads;
    ReadCoverage.countRead();
    const hit = ReadCoverage.lookup(
      FILE,
      { start: 1, end: 100 },
      MTIME,
      SIZE,
      HASH
    );
    expect(hit).toBeDefined();
    ReadCoverage.recordHit(hit?.estimatedBytes ?? 0);
    const stats = ReadCoverage.drainStats();
    expect(stats.reads).toBe(1);
    expect(stats.hits).toBe(1);
    expect(stats.bytesSaved).toBe(hit?.estimatedBytes ?? 0);
    const after = ReadCoverage.drainStats();
    expect(after.reads).toBe(0);
    expect(readsBefore).toBeGreaterThanOrEqual(0);
  });

  test("estimates bytes proportionally to covered lines", () => {
    recordFile(1, 100);
    const hit = ReadCoverage.lookup(
      FILE,
      { start: 1, end: 50 },
      MTIME,
      SIZE,
      HASH
    );
    // 4000 body bytes / 200 total lines = 20 per line; 50 lines ≈ 1000
    expect(hit?.estimatedBytes).toBe(1000);
  });
});
