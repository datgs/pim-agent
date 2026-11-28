import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";

// When compaction replaces the conversation with a summary, details that were
// only implied by the transcript — which files were touched, what the working
// tree looks like — are gone for good. This extension snapshots a compact
// handoff note to ~/.hd/handoff/ whenever compaction completes, and surfaces
// the note at the start of the next session for the same project (and after
// compaction itself) so the agent re-anchors instead of rediscovering.
//
// The note is deliberately mechanical, not a prose summary: prose rots the
// same way MEMORY.md-style learnings do. File lists and git state are facts.

const HANDOFF_TYPE = "session-handoff";
const FRESH_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_DIFF_STAT_LINES = 40;

function handoffDir(): string {
  return (
    process.env.HD_HANDOFF_DIR?.trim() || join(homedir(), ".hd", "handoff")
  );
}

function handoffPath(cwd: string): string {
  const key = cwd.replace(/[^a-zA-Z0-9]/g, "-").replace(/-+/g, "-");
  return join(handoffDir(), `${key}.md`);
}

function run(cwd: string, args: string[]): string | null {
  try {
    const proc = Bun.spawnSync(["git", ...args], { cwd });
    if (proc.exitCode !== 0) {
      return null;
    }
    return proc.stdout.toString().trim();
  } catch {
    return null;
  }
}

export type HandoffSnapshot = {
  readonly cwd: string;
  readonly writtenAt: number;
  readonly reason: string;
  readonly branch: string;
  readonly head: string;
  readonly recentCommits: readonly string[];
  readonly diffStat: readonly string[];
  readonly untracked: readonly string[];
};

export function takeSnapshot(
  cwd: string,
  reason: string
): HandoffSnapshot | null {
  const head = run(cwd, ["rev-parse", "--short", "HEAD"]);
  if (!head) {
    return null;
  }
  return {
    cwd,
    writtenAt: Date.now(),
    reason,
    branch: run(cwd, ["branch", "--show-current"]) || "(detached)",
    head,
    recentCommits: (run(cwd, ["log", "--oneline", "-5"]) || "")
      .split("\n")
      .filter(Boolean),
    diffStat: (run(cwd, ["diff", "--stat", "HEAD"]) || "")
      .split("\n")
      .filter((line) => line.trim() && !line.includes("files changed"))
      .slice(0, MAX_DIFF_STAT_LINES),
    untracked: (run(cwd, ["ls-files", "--others", "--exclude-standard"]) || "")
      .split("\n")
      .filter(Boolean)
      .slice(0, MAX_DIFF_STAT_LINES),
  };
}

export function renderHandoff(snapshot: HandoffSnapshot): string {
  const lines = [
    `# Handoff — ${snapshot.cwd}`,
    `written: ${new Date(snapshot.writtenAt).toISOString()} (${snapshot.reason})`,
    `branch: ${snapshot.branch} @ ${snapshot.head}`,
    "",
    "## recent commits",
    ...(snapshot.recentCommits.length > 0
      ? snapshot.recentCommits.map((c) => `- ${c}`)
      : ["- (none)"]),
    "",
    "## uncommitted changes (diff --stat HEAD)",
    ...(snapshot.diffStat.length > 0
      ? snapshot.diffStat.map((d) => `- ${d.trim()}`)
      : ["- (clean)"]),
    "",
    "## untracked files",
    ...(snapshot.untracked.length > 0
      ? snapshot.untracked.map((u) => `- ${u}`)
      : ["- (none)"]),
    "",
  ];
  return lines.join("\n");
}

async function writeSnapshot(
  cwd: string,
  reason: string
): Promise<{ path: string; snapshot: HandoffSnapshot } | null> {
  const snapshot = takeSnapshot(cwd, reason);
  if (!snapshot) {
    return null;
  }
  const path = handoffPath(cwd);
  try {
    await Bun.write(path, renderHandoff(snapshot));
  } catch {
    return null;
  }
  return { path, snapshot };
}

function isFresh(writtenAt: number, now: number): boolean {
  return now - writtenAt < FRESH_WINDOW_MS;
}

async function readSnapshot(
  cwd: string
): Promise<{ content: string; writtenAt: number } | null> {
  try {
    const file = Bun.file(handoffPath(cwd));
    if (!(await file.exists())) {
      return null;
    }
    const content = await file.text();
    const match = content.match(/^written: (\S+)/m);
    const writtenAt = match ? Date.parse(match[1]!) : 0;
    return { content, writtenAt: Number.isNaN(writtenAt) ? 0 : writtenAt };
  } catch {
    return null;
  }
}

export default function handoff(pi: ExtensionAPI): void {
  // Re-anchor right after compaction: the summary pi produces says nothing
  // about the working tree, and that is exactly what the agent needs next.
  pi.on("session_compact", async (event, ctx) => {
    if (ctx.mode !== "tui") {
      return;
    }
    const written = await writeSnapshot(ctx.cwd, `compaction:${event.reason}`);
    if (!written) {
      return;
    }
    pi.sendMessage(
      {
        customType: HANDOFF_TYPE,
        content: `Handoff snapshot (written just before compaction):\n\n${renderHandoff(written.snapshot)}`,
        display: false,
      },
      { triggerTurn: false }
    );
  });

  pi.on("session_shutdown", async (event, ctx) => {
    if (event.reason === "quit" || event.reason === "new") {
      await writeSnapshot(ctx.cwd, `shutdown:${event.reason}`);
    }
  });

  pi.on("session_start", async (event, ctx) => {
    if (event.reason !== "new" || ctx.mode !== "tui") {
      return;
    }
    const existing = await readSnapshot(ctx.cwd);
    if (!existing || !isFresh(existing.writtenAt, Date.now())) {
      return;
    }
    pi.sendMessage(
      {
        customType: HANDOFF_TYPE,
        content: `A handoff snapshot from a recent session in this directory exists (use /handoff to dismiss this note from context when done):\n\n${existing.content}`,
        display: false,
      },
      { triggerTurn: false }
    );
  });

  pi.registerCommand("handoff", {
    description:
      "Write a handoff snapshot now, or show the existing one: /handoff [write]",
    handler: async (args, ctx: ExtensionContext) => {
      if (args.trim() === "write") {
        const written = await writeSnapshot(ctx.cwd, "manual");
        const message = written
          ? `Handoff written to ${written.path}`
          : "Not a git repository — nothing to snapshot.";
        if (ctx.hasUI) {
          ctx.ui.notify(message, written ? "info" : "warning");
        } else {
          console.log(message);
        }
        return;
      }
      const existing = await readSnapshot(ctx.cwd);
      const message = existing
        ? existing.content
        : "No handoff snapshot for this directory yet.";
      if (ctx.hasUI) {
        ctx.ui.notify(message, "info");
      } else {
        console.log(message);
      }
    },
  });
}
