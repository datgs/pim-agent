import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ReadCoverage } from "../../shared/ReadCoverage";

const STATS_PATH = `${process.env.HOME}/.pi/read-dedup-stats.jsonl`;
const ERRORS_PATH = `${process.env.HOME}/.pi/read-dedup-errors.jsonl`;

// Fail-open means dedup errors degrade to a plain read — invisible by
// design. But a permanently broken dedup must not be invisible forever:
// it would show up only as a mysteriously zero hit rate in the stats.
const reported = new Set<string>();
export function reportOnce(where: string, err: unknown): void {
  const key = `${where}:${err instanceof Error ? err.message : String(err)}`;
  if (reported.has(key)) {
    return;
  }
  reported.add(key);
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      where,
      error: err instanceof Error ? err.message : String(err),
    });
    appendFileSync(ERRORS_PATH, line + "\n");
  } catch {
    // Reporting itself must never break the read path either.
  }
}

// Below this estimate the stub indirection costs more in reference-following
// than the bytes it saves.
export const MIN_SAVINGS_BYTES = 1024;

export function makeStub(
  path: string,
  coveredStart: number,
  coveredEnd: number
): string {
  return (
    `[already read] ${path} lines ${coveredStart}-${coveredEnd} are unchanged ` +
    `since your earlier read in this session (mtime+size verified identical) — ` +
    `refer to that tool result instead of re-reading. The content is guaranteed ` +
    `identical, so do not re-read just to "refresh" it. Only read again if you ` +
    `need lines outside this range.`
  );
}

function fingerprint(
  absolutePath: string
): { mtimeMs: number; size: number } | undefined {
  try {
    const stat = statSync(absolutePath);
    if (!stat.isFile()) {
      return undefined;
    }
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return undefined;
  }
}

/**
 * Decide whether this read is fully covered by content the model already
 * received this session. Returns the stub text on a hit, undefined for a
 * real read. Containment-only by design: partial overlap falls through
 * rather than ever handing the model fragmented content.
 */
export async function tryDedup(
  absolutePath: string,
  start: number,
  end: number | undefined
): Promise<string | undefined> {
  ReadCoverage.countRead();
  if (!ReadCoverage.hasCoverage(absolutePath)) {
    return undefined;
  }
  const stat = fingerprint(absolutePath);
  if (!stat) {
    return undefined;
  }
  // The hash — not the stat — decides identity. Stat-only fingerprints
  // collide when an edit preserves size within one mtime tick (or a
  // rewrite restores both); hashing the bytes on disk right now closes
  // that class entirely. Cost is bounded: this read happens only when
  // coverage exists, and Bun streams it in microseconds-to-milliseconds
  // for text-file sizes.
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await Bun.file(absolutePath).arrayBuffer());
  } catch {
    return undefined;
  }
  const contentHash = new Bun.CryptoHasher("sha1").update(bytes).digest("hex");
  const hit = ReadCoverage.lookup(
    absolutePath,
    { start, ...(end === undefined ? {} : { end }) },
    stat.mtimeMs,
    stat.size,
    contentHash
  );
  if (!hit) {
    return undefined;
  }
  const stub = makeStub(absolutePath, hit.coveredStart, hit.coveredEnd);
  if (hit.estimatedBytes - stub.length < MIN_SAVINGS_BYTES) {
    return undefined;
  }
  ReadCoverage.recordHit(hit.estimatedBytes - stub.length);
  return stub;
}

/** Record the lines actually emitted so later reads can dedup against them. */
export function recordRead(
  absolutePath: string,
  visibleStart: number,
  visibleEnd: number,
  totalLines: number,
  bodyBytes: number,
  contentHash: string
): void {
  const stat = fingerprint(absolutePath);
  if (!stat) {
    return;
  }
  ReadCoverage.record(
    absolutePath,
    visibleStart,
    visibleEnd,
    totalLines,
    bodyBytes,
    stat.mtimeMs,
    stat.size,
    contentHash
  );
}

/**
 * Wire coverage invalidation and stats flushing. A stub refers to an
 * earlier result; if that result leaves the context the reference dangles,
 * so compaction, tree navigation, and session switches all force a clear.
 */
export function registerDedupLifecycle(pi: ExtensionAPI): void {
  pi.on("session_compact", () => ReadCoverage.clear());
  pi.on("session_tree", () => ReadCoverage.clear());
  pi.on("session_before_switch", () => ReadCoverage.clear());

  pi.on("session_shutdown", () => {
    const stats = ReadCoverage.drainStats();
    ReadCoverage.clear();
    if (stats.reads === 0) {
      return;
    }
    try {
      mkdirSync(dirname(STATS_PATH), { recursive: true });
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        reads: stats.reads,
        hits: stats.hits,
        bytesSaved: stats.bytesSaved,
      });
      appendFileSync(STATS_PATH, line + "\n");
    } catch {
      // Measurement must never break the session.
    }
  });
}
