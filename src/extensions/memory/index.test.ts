import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryStore } from "./store";
import { runVerify } from "./verify";

// End-to-end of the design contract: capture → search → verify → evict.
// The pi tool-registration plumbing is covered by Tools tests elsewhere;
// this covers the memory-specific logic chain the design doc specifies.

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memflow-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("memory design contract", () => {
  test("capture, recall, verify-pass flow", async () => {
    const store = new MemoryStore(join(dir, "items.jsonl"));
    const item = store.add({
      kind: "gotcha",
      text: "the frobnicate flag must stay enabled in production",
      project: "/proj",
      verify: "true",
    });
    const hits = store.search("frobnicate", "/proj", 5);
    expect(hits.length).toBe(1);
    const hit = hits[0];
    expect(hit).toBeDefined();
    const outcome = await runVerify(hit!, dir);
    expect(outcome.status).toBe("pass");
    store.markVerified(item.id);
    store.reload();
    expect(
      store.search("frobnicate", "/proj", 5)[0]?.lastVerified
    ).not.toBeNull();
  });

  test("verify-fail eviction removes stale memory", async () => {
    const store = new MemoryStore(join(dir, "items.jsonl"));
    const item = store.add({
      kind: "fix",
      text: "the bug is fixed in module zzz",
      project: "/proj",
      verify: "exit 1",
    });
    const outcome = await runVerify(item, dir);
    expect(outcome.status).toBe("fail");
    // The tool's contract: fail → evict.
    if (outcome.status === "fail") {
      store.evict(item.id);
    }
    expect(store.search("bug fixed", "/proj", 5).length).toBe(0);
  });

  test("global memories surface in unrelated projects but rank lower", () => {
    const store = new MemoryStore(join(dir, "items.jsonl"));
    store.add({
      kind: "gotcha",
      text: "provider timeout quirk",
      project: null,
    });
    store.add({
      kind: "gotcha",
      text: "provider timeout handling here",
      project: "/proj",
    });
    const hits = store.search("provider timeout", "/proj", 5);
    expect(hits.length).toBe(2);
    expect(hits[0]?.project).toBe("/proj");
    const otherHits = store.search("provider timeout", "/unrelated", 5);
    expect(otherHits.length).toBe(2); // both match textually; global still surfaces
  });
});
