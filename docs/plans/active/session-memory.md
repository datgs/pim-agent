# Design pass — session memory for long-horizon work

*Status: approved for implementation 2026-12-26 (user decisions below). Sources:
Atlassian Engram (Dec 17, measured recall gains), "Remembering Is Not
Being Right" (arXiv 2612.11030, 28-day multi-harness study), AJAICS
long-horizon reliability (180 tasks), "Self-Induced Livelock" (arXiv
2612.29384). Existing infrastructure: journal indexer at
`src/extensions/journal/` — sqlite index over session journals at
`~/.hd/memory/index.db`, `journal_search` tool already live.*

## Why now — the evidence that reframed this direction

The roadmap previously rejected long-term memory (staleness risk,
privacy). Three December findings answer the rejection:

1. **Engram measured the value**: memory raised file recall +46% and
   code-change recall +32% on the hardest third of tasks — "memory helps
   most where the agent struggles most". Critically, their design
   revalidates memories when code changes and evicts what is never
   recalled or no longer valid. Staleness is an engineering problem
   with a known answer, not a deal-breaker.
2. **"Remembering Is Not Being Right" measured the failure mode**:
   agents hold state in context and files, but *no harness checks that
   state against the source of truth*. 53% of failures in multi-day runs
   are "carry" failures — acting on wrong values drifted from records.
   Structured records alone do NOT fix it (9.4pt gain, below their
   significance threshold) — the record must be *checked against source*
   when used.
3. **Compaction makes it worse, not better**: each compaction drops
   accuracy to ≤31% before runs end. Anything important that lives only
   in conversation context is one compaction away from corruption. The
   livelock paper independently shows pi is a victim harness of the
   read→compact→re-read cycle.

Synthesis: for week-long autonomy, memory is not optional — but memory
without verification is actively harmful (drifted records cause more
failures than missing ones). The design target is therefore not
"memory" but **verifiable memory**.

## The three required properties (from the evidence, non-negotiable)

1. **Source-checkable**: every memory item carries enough provenance to
   re-verify it against ground truth (the file/commit/session it was
   derived from). A memory that cannot be re-checked is a liability, not
   an asset.
2. **Checkpointed**: memory mutations follow the same lifecycle as the
   work they describe — written when verified work completes, never
   speculative. Aligns with the commit-per-verified-subtask pattern for
   autonomous mode.
3. **Compaction-independent**: memory lives entirely outside the
   conversation (files + sqlite). Compaction can only destroy context,
   never memory.

## What already exists (do not rebuild)

- Journal indexer: sqlite FTS over session files, `journal_search` tool
  querying past user prompts. This is *recall of what the user asked*,
  not *recall of what was learned* — the missing half.
- `hd-tasks`-style skills and pi's own session resume — continuity of
  work, not continuity of knowledge.

## Proposed design: two-layer memory

### Layer 1 — extraction (write path)

At session end (or subtask verification in autonomous mode), a cheap
extraction pass reads the session's journal segment and writes memory
items to `~/.hd/memory/items.jsonl` (append-only, per-machine):

```json
{
  "id": "mem_<sha1-8>",
  "created": "2026-12-26T10:00:00Z",
  "project": "/Users/datgs/Workspace/HD/pim-agent",
  "kind": "decision|constraint|convention|fix|gotcha",
  "text": "swe-2.1 tool call ids exceed the 64-char Responses API limit",
  "source": {
    "session": "2026-12-24T...jsonl",
    "commit": "9dedcd2",
    "files": ["src/extensions/tool-call-id/index.ts"]
  },
  "verify": "grep -n 'maxLength' src/extensions/tool-call-id/index.ts",
  "recalls": 0,
  "lastRevalidated": null
}
```

Key decisions embedded here:

- **`verify` field is the core innovation over Engram-clones**: a cheap
  executable check (shell command or file-existence/range probe) that
  confirms the memory still describes reality. When recall surfaces a
  memory whose verify fails, the item is evicted *on the spot* and the
  agent is told it was stale — turning staleness from silent corruption
  into a self-cleaning signal. Directly answers paper-2's carry-failure
  finding: the record is checked against source *at use time*, which is
  what their structured-record experiment lacked.
- **`source.files` enables passive invalidation**: the same mechanism
  Engram uses — when the indexed files change (git-tracked hash), items
  referencing them are flagged for revalidation. Cheap because the
  journal indexer already watches file state.
- **Extraction cost**: one small-model pass per session (~500-2000
  tokens) or mechanical-only for structured events. Pre-registered
  decision: start mechanical-only (decisions explicitly recorded during
  the session via a `memory_note` tool the agent calls when it learns
  something durable), because LLM extraction adds a cost-per-session
  that must justify itself with recall-quality data we do not yet have.
  LLM extraction is the phase-2 candidate if mechanical capture proves
  too sparse.

### Layer 2 — recall (read path)

A `memory_search` tool (sibling to `journal_search`): keyword/FTS over
memory items, filtered by project affinity (current repo first, then
cross-project). Results are returned **with their staleness state**:

```
1. [decision, 12-24] swe-2.1 tool call ids exceed 64-char Responses limit
   verify: PASS (checked now) | source: tool-call-id/index.ts
```

The agent chooses when to search — the system prompt gains one line
pointing at the tool for "when you need project context you don't have".
No automatic injection: auto-injection is a prefix-stability hazard
(D2-class defect) and burns tokens on irrelevant recalls; the Engram
data shows recall matters on hard tasks where the agent *knows* it is
missing context, which is exactly when it will search.

### Eviction

Three eviction paths, all mechanical:

1. **Verify-fail at recall**: item evicted immediately, agent informed.
2. **File-change invalidation**: periodic pass (piggyback on journal
   indexing) flags items whose source files changed; flagged items are
   re-verified, evicted if the verify no longer passes, re-validated
   timestamp updated otherwise.
3. **Never-recalled decay**: items with zero recalls after N days
   (initially 60) are evicted on the assumption that unused knowledge
   was not worth capturing — Engram's eviction rule, which also bounds
   the corpus so FTS quality does not degrade.

## What this design deliberately does NOT do

- **No cloud/shared memory** — everything stays in `~/.hd` on the
  machine. Privacy objection from the original roadmap rejection is
  structurally answered. Team-shared memory is a separate future
  question (Engram-scale infrastructure, not an extension pack's job).
- **No automatic context injection** — explained above.
- **No LLM extraction in phase 1** — explained above.
- **No rewriting of journal** — journal stays append-only truth; memory
  items are derived, evictable, re-derivable. The journal is the source
  of truth that verifies can't reach back to; memory is a cache over it
  with the same fail-open philosophy as read-dedup.

## Pre-registered measurement plan (learned from dedup)

Before building, define removal criteria. Proposal:

- **Recall usage**: `memory_search` called in <10% of eligible sessions
  (sessions where the agent lacks context the memory actually holds —
  approximated by: sessions in repos with ≥5 memory items) after 4
  weeks = capture or recall UX is wrong, kill or redesign.
- **Verify-fail rate**: >30% of recalls failing verify = extraction is
  capturing ephemera, not durable knowledge = redesign extraction, not
  recall.
- **Measured harm check**: any session where a stale memory demonstrably
  caused wrong action (user report or journal evidence) counts double
  against the feature — this is the carry-failure mode and it is worse
  than no memory.

Checkpoint: same rhythm as containment-dedup — first measurement 2
weeks after deployment, verdict at 4 weeks.

## User decisions (2026-12-26) — implementation contract

1. **Capture trigger: explicit `memory_note` tool.** The agent decides
   in-session what is durable. Risk accepted: agent may forget to call
   it; mitigated by one system-prompt line and usage examples in the
   tool description.
2. **Cross-project memory: allowed.** `project` nullable — null is
   machine-global (e.g. model/provider gotchas), ranked below
   project-local hits but still surfaced.
3. **Phase 1 interactive-only.** Autonomous-mode checkpoint integration
   is a separate future pass.
