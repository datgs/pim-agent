import { describe, expect, test } from "bun:test";
import type { MemoryItem } from "./store";
import { runVerify } from "./verify";

function item(verify: string | null): MemoryItem {
  return {
    id: "mem_test",
    created: new Date().toISOString(),
    project: null,
    kind: "gotcha",
    text: "test",
    files: [],
    verify,
    recalls: 0,
    lastVerified: null,
  };
}

describe("runVerify", () => {
  test("exit 0 means pass", async () => {
    const outcome = await runVerify(item("true"), process.cwd());
    expect(outcome.status).toBe("pass");
  });

  test("non-zero exit means fail with output", async () => {
    const outcome = await runVerify(
      item("echo evidence 1>&2; exit 1"),
      process.cwd()
    );
    expect(outcome.status).toBe("fail");
    if (outcome.status === "fail") {
      expect(outcome.output).toContain("evidence");
    }
  });

  test("no verify command is unverifiable", async () => {
    const outcome = await runVerify(item(null), process.cwd());
    expect(outcome.status).toBe("unverifiable");
  });

  test("a hanging command is killed by timeout, not fatal", async () => {
    const outcome = await runVerify(item("sleep 30"), process.cwd());
    // Killed process exits non-zero → fail is acceptable; the point is
    // this test finishes in seconds rather than hanging for 30.
    expect(["fail", "unverifiable"]).toContain(outcome.status);
  }, 10000);
});
