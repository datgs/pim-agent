import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryStore } from "./store";

let dir: string;
let store: MemoryStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memstore-"));
  store = new MemoryStore(join(dir, "items.jsonl"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("MemoryStore", () => {
  test("adds and searches items", () => {
    store.add({
      kind: "gotcha",
      text: "swe-2.1 tool call ids exceed the 64-char Responses API limit",
      project: null,
      verify: "true",
    });
    const hits = store.search("swe-2.1 tool call", "/some/project", 5);
    expect(hits.length).toBe(1);
    expect(hits[0]?.kind).toBe("gotcha");
    expect(hits[0]?.project).toBeNull();
  });

  test("project-local items outrank global ones", () => {
    store.add({ kind: "gotcha", text: "cache behavior quirk", project: null });
    store.add({
      kind: "decision",
      text: "cache behavior choice for this repo",
      project: "/repo/a",
    });
    const hits = store.search("cache behavior", "/repo/a", 5);
    expect(hits[0]?.project).toBe("/repo/a");
  });

  test("survives reload — items persist to disk", () => {
    store.add({ kind: "fix", text: "fixed the flaky thing", project: "/x" });
    const fresh = new MemoryStore(join(dir, "items.jsonl"));
    expect(fresh.search("flaky", "/x", 5).length).toBe(1);
  });

  test("recordRecall increments counter", () => {
    const item = store.add({ kind: "fix", text: "recall me", project: "/x" });
    store.recordRecall(item.id);
    store.reload();
    expect(store.search("recall me", "/x", 5)[0]?.recalls).toBe(1);
  });

  test("evict removes item permanently", () => {
    const item = store.add({ kind: "fix", text: "evict me", project: "/x" });
    expect(store.evict(item.id)).toBe(true);
    expect(store.search("evict me", "/x", 5).length).toBe(0);
    expect(store.evict("nonexistent")).toBe(false);
  });

  test("search ignores one-character terms", () => {
    store.add({ kind: "fix", text: "a b c irrelevant", project: "/x" });
    expect(store.search("a b", "/x", 5).length).toBe(0);
  });

  test("corrupt lines are dropped without losing valid items", () => {
    store.add({ kind: "fix", text: "good item here", project: "/x" });
    const path = join(dir, "items.jsonl");
    writeFileSync(
      path,
      "not json\n" +
        JSON.stringify(store.search("good", "/x", 1)[0] ?? {}) +
        "\n"
    );
    store.reload();
    expect(store.count()).toBe(1);
    expect(store.search("good item", "/x", 5).length).toBe(1);
  });
});
