type Interval = {
  readonly start: number;
  readonly end: number;
};

type Entry = {
  readonly mtimeMs: number;
  readonly size: number;
  readonly contentHash: string;
  readonly totalLines: number;
  readonly bodyBytes: number;
  intervals: Interval[];
};

export type CoverageRequest = {
  readonly start: number;
  readonly end?: number;
};

export type CoverageHit = {
  readonly coveredStart: number;
  readonly coveredEnd: number;
  readonly estimatedBytes: number;
};

/**
 * Tracks which line ranges of which files the model has verifiably seen
 * this session, so a repeated read fully inside already-seen content can
 * be answered with a stub instead of disk bytes.
 *
 * Correctness rests on three rules, in order:
 * 1. A hit requires the file's current mtime+size fingerprint to equal
 *    the fingerprint recorded when the intervals were read — anything
 *    written since (including edits invisible to the harness, via bash)
 *    fails the check and the entry is dropped.
 * 2. Only full containment is a hit. Partial overlap never yields
 *    fragmented content — the model either has every line it asked for
 *    or gets a real read.
 * 3. Anything that can remove earlier output from context (compaction,
 *    tree navigation, session switch) clears all coverage, because a
 *    stub referring to vanished content is a hallucination vector.
 */
export class ReadCoverage {
  private static entries = new Map<string, Entry>();
  private static reads = 0;
  private static hits = 0;
  private static bytesSaved = 0;

  /**
   * Decide whether the requested range is fully covered by what was read
   * before. Returns the covered window and an estimate of the bytes the
   * stub saves, or undefined when a real read is required. A failed
   * fingerprint drops the entry so later reads do not re-pay the stat
   * comparison against dead coverage.
   */
  public static lookup(
    absolutePath: string,
    request: CoverageRequest,
    mtimeMs: number,
    size: number,
    contentHash: string
  ): CoverageHit | undefined {
    const entry = ReadCoverage.entries.get(absolutePath);
    if (!entry) {
      return undefined;
    }
    // Content hash decides identity. mtime+size remain part of the record
    // only so callers can cheaply prefilter — a hit requires the hash of
    // the bytes on disk right now to equal the hash of the bytes the
    // model saw, which closes the same-size-same-mtime collision class
    // that a stat-only fingerprint leaves open.
    if (entry.contentHash !== contentHash) {
      ReadCoverage.entries.delete(absolutePath);
      return undefined;
    }

    if (request.start > entry.totalLines) {
      return undefined;
    }

    const end = Math.min(request.end ?? entry.totalLines, entry.totalLines);
    for (const interval of entry.intervals) {
      if (interval.start <= request.start && end <= interval.end) {
        const coveredLines = end - request.start + 1;
        const bytesPerLine = entry.bodyBytes / Math.max(entry.totalLines, 1);
        const estimatedBytes = Math.round(coveredLines * bytesPerLine);
        return {
          coveredStart: Math.max(interval.start, request.start),
          coveredEnd: end,
          estimatedBytes,
        };
      }
      if (interval.start > request.start) {
        break;
      }
    }
    return undefined;
  }

  /**
   * Merge a freshly emitted visible window into the file's coverage.
   * When the fingerprint changed (or no entry exists) the coverage resets
   * to just this window — coverage only ever describes one version of
   * the file, never a mixture of versions.
   */
  public static record(
    absolutePath: string,
    visibleStart: number,
    visibleEnd: number,
    totalLines: number,
    bodyBytes: number,
    mtimeMs: number,
    size: number,
    contentHash: string
  ): void {
    let entry = ReadCoverage.entries.get(absolutePath);
    if (!entry || entry.contentHash !== contentHash) {
      entry = {
        mtimeMs,
        size,
        contentHash,
        totalLines,
        bodyBytes,
        intervals: [],
      };
      ReadCoverage.entries.set(absolutePath, entry);
    }

    entry.intervals.push({ start: visibleStart, end: visibleEnd });
    entry.intervals.sort((a, b) => a.start - b.start);
    const merged: Interval[] = [];
    for (const interval of entry.intervals) {
      const last = merged.at(-1);
      if (last && interval.start <= last.end + 1) {
        merged[merged.length - 1] = {
          start: last.start,
          end: Math.max(last.end, interval.end),
        };
      } else {
        merged.push({ ...interval });
      }
    }
    entry.intervals = merged;
  }

  /** True when any coverage exists for the path — lets callers skip the
   * content-hash disk read entirely when there is nothing to hit. */
  public static hasCoverage(absolutePath: string): boolean {
    return ReadCoverage.entries.has(absolutePath);
  }

  /** Drop one file's coverage — the harness itself just wrote to it. */
  public static invalidate(absolutePath: string): void {
    ReadCoverage.entries.delete(absolutePath);
  }

  /** Drop everything — earlier output may be leaving the context. */
  public static clear(): void {
    ReadCoverage.entries.clear();
  }

  public static countRead(): void {
    ReadCoverage.reads += 1;
  }

  public static recordHit(bytesSaved: number): void {
    ReadCoverage.hits += 1;
    ReadCoverage.bytesSaved += bytesSaved;
  }

  public static drainStats(): {
    readonly reads: number;
    readonly hits: number;
    readonly bytesSaved: number;
  } {
    const stats = {
      reads: ReadCoverage.reads,
      hits: ReadCoverage.hits,
      bytesSaved: ReadCoverage.bytesSaved,
    };
    ReadCoverage.reads = 0;
    ReadCoverage.hits = 0;
    ReadCoverage.bytesSaved = 0;
    return stats;
  }
}
