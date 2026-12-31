import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Tools } from "../../shared/Tools";
import { MemoryStore, type MemoryItem } from "./store";
import { runVerify } from "./verify";

const KINDS = [
  "decision",
  "constraint",
  "convention",
  "fix",
  "gotcha",
] as const;

const memoryNoteSchema = Type.Object({
  text: Type.String({
    description:
      "The durable knowledge in one or two sentences. Write it so a future agent with zero context understands it — include the why, not just the what.",
  }),
  kind: Type.Union(KINDS.map((k) => Type.Literal(k)) as never, {
    description:
      "decision = a choice that was made and why; constraint = a rule that must not be violated; convention = how this project does things; fix = a bug and its resolution; gotcha = a surprising behavior worth remembering",
  }),
  global: Type.Optional(
    Type.Boolean({
      description:
        "true when this applies beyond the current project (e.g. model/provider quirks). Default false = project-local.",
    })
  ),
  files: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Repo files this memory is about — used for passive invalidation when they change.",
    })
  ),
  verify: Type.Optional(
    Type.String({
      description:
        "A cheap shell command (under 5s) that exits 0 only if this memory still describes reality, e.g. 'grep -q maxLength src/extensions/tool-call-id/index.ts'. It runs when the memory is recalled; a failure evicts the memory as stale. Omit when nothing checkable exists.",
    })
  ),
});

const memorySearchSchema = Type.Object({
  query: Type.String({ description: "Keyword search over memory items" }),
  limit: Type.Optional(
    Type.Number({ description: "Maximum results, default 5" })
  ),
});

type NoteInput = Static<typeof memoryNoteSchema>;
type SearchInput = Static<typeof memorySearchSchema>;

function formatHit(item: MemoryItem, verifyLabel: string, cwd: string): string {
  const date = item.created.slice(0, 10);
  const scope =
    item.project === null
      ? "global"
      : item.project === cwd || cwd.startsWith(item.project + "/")
        ? "this project"
        : item.project;
  const files =
    item.files.length > 0 ? ` | files: ${item.files.join(", ")}` : "";
  return `[${item.kind}, ${date}, ${scope}] ${item.text}\n  verify: ${verifyLabel}${files}`;
}

export default function (pi: ExtensionAPI): void {
  let store: MemoryStore | undefined;
  const getStore = (): MemoryStore => {
    store ??= new MemoryStore();
    return store;
  };

  Tools.register<typeof memoryNoteSchema>(pi, {
    name: "memory_note",
    label: "memory note",
    description:
      "Capture durable knowledge worth remembering across sessions — a decision and its reason, a hard-won fix, a project convention, a constraint, or a surprising gotcha. Use when you learn something that cost effort to discover and would cost effort again: how this project does X, why Y was chosen, that provider Z behaves unexpectedly. Do NOT capture things obvious from reading the code, task-specific ephemeral state, or anything already documented in the repo. Prefer a verify command when something cheap and checkable exists.",
    parameters: memoryNoteSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const input = params as NoteInput;
      const item = getStore().add({
        kind: input.kind,
        text: input.text,
        project: input.global ? null : ctx.cwd,
        files: input.files ?? [],
        verify: input.verify ?? null,
      });
      return {
        content: [
          {
            type: "text",
            text: `Memory captured (${item.id}${input.global ? ", global" : ", project-local"}${item.verify ? ", verifiable" : ""}).`,
          },
        ],
        details: { id: item.id },
      };
    },
  });

  Tools.register<typeof memorySearchSchema>(pi, {
    name: "memory_search",
    label: "memory search",
    description:
      "Search durable knowledge captured in past sessions across all projects — decisions, constraints, conventions, fixes, gotchas. Use when you need project context you don't have, before re-deriving something that may already be known: 'how does this project handle X', 'why was Y chosen', 'what broke with Z before'. Project-local memories rank first, then global ones. Each result shows whether its verify check passes right now — memories that fail verification are evicted automatically.",
    parameters: memorySearchSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const input = params as SearchInput;
      const s = getStore();
      const hits = s.search(input.query, ctx.cwd, input.limit ?? 5);
      if (hits.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No memories match. Either nothing was captured on this topic yet, or it was never worth remembering.",
            },
          ],
          details: { count: 0 },
        };
      }

      const lines: string[] = [];
      const evicted: string[] = [];
      for (const [i, item] of hits.entries()) {
        s.recordRecall(item.id);
        const outcome = await runVerify(item, ctx.cwd);
        if (outcome.status === "fail") {
          s.evict(item.id);
          evicted.push(item.id);
          lines.push(
            `${i + 1}. [${item.kind}] ${item.text}\n  verify: FAILED — memory was stale and has been evicted. Do not rely on it. (${outcome.output.split("\n")[0]})`
          );
          continue;
        }
        const label =
          outcome.status === "pass"
            ? "PASS (checked now)"
            : item.verify
              ? "unverifiable (command error)"
              : "no check";
        if (outcome.status === "pass") {
          s.markVerified(item.id);
        }
        lines.push(`${i + 1}. ${formatHit(item, label, ctx.cwd)}`);
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { count: hits.length, evicted },
      };
    },
  });
}
