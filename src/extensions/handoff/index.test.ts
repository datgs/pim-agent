import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import handoff, { renderHandoff, takeSnapshot } from "./index";

function git(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@test",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@test",
    },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function initRepo(cwd: string): void {
  git(cwd, ["init", "-b", "main"]);
  writeFileSync(join(cwd, "file.txt"), "init");
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "-m", "init"]);
}

describe("takeSnapshot", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pim-handoff-test-"));
    initRepo(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("captures branch, head, and recent commits", () => {
    const snapshot = takeSnapshot(dir, "test")!;
    expect(snapshot.branch).toBe("main");
    expect(snapshot.head).toHaveLength(7);
    expect(snapshot.recentCommits[0]).toContain("init");
  });

  test("clean tree shows empty diff and untracked lists", () => {
    const snapshot = takeSnapshot(dir, "test")!;
    expect(snapshot.diffStat).toHaveLength(0);
    expect(snapshot.untracked).toHaveLength(0);
  });

  test("captures uncommitted changes and untracked files", () => {
    writeFileSync(join(dir, "file.txt"), "modified content here");
    writeFileSync(join(dir, "new-file.ts"), "export {};");
    const snapshot = takeSnapshot(dir, "test")!;
    expect(snapshot.diffStat.some((line) => line.includes("file.txt"))).toBe(
      true
    );
    expect(snapshot.untracked).toContain("new-file.ts");
  });

  test("returns null outside a git repository", () => {
    const plain = mkdtempSync(join(tmpdir(), "pim-handoff-plain-"));
    try {
      expect(takeSnapshot(plain, "test")).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe("renderHandoff", () => {
  test("renders all sections", () => {
    const dir = mkdtempSync(join(tmpdir(), "pim-handoff-test-"));
    try {
      initRepo(dir);
      const content = renderHandoff(takeSnapshot(dir, "compaction:threshold")!);
      expect(content).toContain("# Handoff —");
      expect(content).toContain("branch: main @");
      expect(content).toContain("## recent commits");
      expect(content).toContain("## uncommitted changes");
      expect(content).toContain("## untracked files");
      expect(content).toContain("(clean)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type Harness = {
  emit: (event: string, data?: Record<string, unknown>) => Promise<void>;
  command: (args: string) => Promise<string>;
  messages: () => { customType: string; content: string }[];
};

function createHarness(cwd: string, reason = "new"): Harness {
  const handlers = new Map<string, ((event: any, ctx: any) => unknown)[]>();
  const commands = new Map<string, (args: string, ctx: any) => unknown>();
  const messages: { customType: string; content: string }[] = [];
  const notifications: string[] = [];
  const pi = {
    on: (event: string, handler: (e: any, ctx: any) => unknown) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerCommand: (
      name: string,
      def: { handler: (args: string, ctx: any) => unknown }
    ) => {
      commands.set(name, def.handler);
    },
    sendMessage: (message: { customType: string; content: string }) => {
      messages.push(message);
    },
  } as unknown as ExtensionAPI;

  handoff(pi);

  const ctx = {
    cwd,
    mode: "tui",
    hasUI: true,
    ui: { notify: (message: string) => notifications.push(message) },
  } as unknown as ExtensionContext;

  return {
    emit: async (event, data = {}) => {
      for (const handler of handlers.get(event) ?? []) {
        await handler({ type: event, reason, ...data }, ctx);
      }
    },
    command: async (args) => {
      notifications.length = 0;
      await commands.get("handoff")?.(args, ctx);
      return notifications[0] ?? "";
    },
    messages: () => messages,
  };
}

describe("handoff extension", () => {
  let dir: string;
  let hdDir: string;
  const savedDir = process.env.HD_HANDOFF_DIR;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pim-handoff-test-"));
    hdDir = mkdtempSync(join(tmpdir(), "pim-handoff-hd-"));
    process.env.HD_HANDOFF_DIR = hdDir;
    initRepo(dir);
  });

  afterEach(() => {
    if (savedDir === undefined) {
      delete process.env.HD_HANDOFF_DIR;
    } else {
      process.env.HD_HANDOFF_DIR = savedDir;
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(hdDir, { recursive: true, force: true });
  });

  test("compaction writes a snapshot and injects it into the session", async () => {
    const harness = createHarness(dir);
    await harness.emit("session_compact", { reason: "threshold" });

    const files = Bun.file(
      join(hdDir, `${dir.replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-")}.md`)
    );
    expect(await files.exists()).toBe(true);

    const messages = harness.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content).toContain("Handoff snapshot");
    expect(messages[0]!.content).toContain("branch: main");
  });

  test("shutdown writes a snapshot without injecting a message", async () => {
    const harness = createHarness(dir);
    await harness.emit("session_shutdown", { reason: "quit" });
    expect(harness.messages()).toHaveLength(0);
  });

  test("a fresh snapshot is re-injected when a new session starts", async () => {
    const first = createHarness(dir);
    await first.emit("session_shutdown", { reason: "quit" });

    const second = createHarness(dir);
    await second.emit("session_start", { reason: "new" });
    expect(second.messages()).toHaveLength(1);
    expect(second.messages()[0]!.content).toContain("handoff snapshot");
  });

  test("a stale snapshot is not re-injected", async () => {
    mkdirSync(hdDir, { recursive: true });
    const key = dir.replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-");
    writeFileSync(
      join(hdDir, `${key}.md`),
      "# Handoff\nwritten: 2020-01-01T00:00:00.000Z (compaction)\n"
    );
    const harness = createHarness(dir);
    await harness.emit("session_start", { reason: "new" });
    expect(harness.messages()).toHaveLength(0);
  });

  test("/handoff write creates a snapshot on demand", async () => {
    const harness = createHarness(dir);
    const notice = await harness.command("write");
    expect(notice).toContain("Handoff written");
  });

  test("/handoff shows existing content", async () => {
    const harness = createHarness(dir);
    await harness.command("write");
    const notice = await harness.command("");
    expect(notice).toContain("# Handoff —");
  });
});
