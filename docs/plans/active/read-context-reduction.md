# Design pass — read-side context reduction

*Status: direction pivoted 2026-12-17 after measurement. Originally an
AST-outline design; the measurement gate below killed TS-only AST outlines
and replaced the target with overlap-aware dedup. Sources: Google
"Designing Better Loops", Microsoft Reprise, journal replay of 1,623 read
calls across 39 sessions (Dec 4-17).*

## Measurement gate results (2026-12-17) — decisive

Journal replay of all read-tool calls since Dec 4 (1,623 calls, 5.4MB):

| Finding | Number | Consequence |
| --- | --- | --- |
| Exploration-shaped reads | 28.6% of bytes | passed the 20% gate — but… |
| …of which TypeScript | 14% of exploration reads (~4% total bytes) | **TS-only AST outline dead on paper** — md (50%) and py (18%) dominate exploration |
| Re-reads of same file in session | 1,105 of 1,623 calls | the real bulk is repetition after all |
| Re-reads that are exact-range duplicates | 83 (7.5%) | why exact-key dedup died at 1.4% — the model always shifts ranges slightly |
| **Re-reads fully contained in previously-read ranges** | **763 (69%)** | the correct dedup key is containment, not equality |
| Wasted bytes in contained re-reads | 2.2MB of 5.4MB (**41% of all read traffic**) | the actual optimization target |
| Re-reads with a write to the same file in between | 34% | invalidation cost — effective hit floor ~45% of re-reads, still 30x better than exact-key |

The user's hypothesis (same file, same intent, slightly different ranges
each time) is confirmed by data. Exact-key dedup's theory was right; its
key was wrong.

## Pivoted design: overlap-aware (containment) dedup — approved to build

Gate pre-registered before replay: containment under ~40% of re-reads =
do not build. Result 69% — build approved.

Design rules (fixed in the risk pass, non-negotiable):

1. **Containment only** — a read is stubbed only if its entire requested
   range lies inside the union of previously-read ranges of the same file.
   Partial overlap falls through to a full read. The model never receives
   fragmented content.
2. **Intervals, not keys** — per file, merged line intervals of what the
   model has verifiably seen. Interval arithmetic correctness is the
   highest-risk code; test coverage there is dense.
3. **Fingerprint per hit** — stat mtime+size must match the fingerprint
   recorded when the intervals were read. Any external modification
   (including edits via bash, invisible to the harness) fails the check
   and falls through to a real read.
4. **Full invalidation on write/edit** — the edit/write tools invalidate
   the file's intervals entirely (line numbers shift; no smart partial
   invalidation in phase 1 — revisit only if measurement shows
   invalidation is the bottleneck).
5. **Lifecycle clears** — compaction, tree navigation, session switch all
   clear everything (dangling-reference risk: a stub referring to content
   no longer in context is a hallucination vector).
6. **Visible-range truth** — only lines actually emitted to the model
   count as "read". A byte-cap-truncated read covers only its visible
   window, not the requested range. For containment checks, the requested
   range is compared against visible intervals; requested end beyond the
   file's total lines is clamped by totalLines when known.
7. **Open-ended reads** (no end param) — containment requires the cached
   totalLines to be covered by the interval union; otherwise falls
   through. Conservative by construction.
8. **Size gate** — same as before: hits whose stub would save under
   ~1KB are passed through as real reads (stub indirection not worth it).

Measurement plan (pre-registered before building):
- Same stats files as before: reads/hits/bytesSaved per session to
  `~/.pi/read-dedup-stats.jsonl`, errors to `read-dedup-errors.jsonl`.
- **Removal criterion: after 2 weeks of real use, hit rate under 20% of
  re-reads (not of all reads) = remove.** Replay predicts ~45-69% of
  re-reads as the achievable band; 20% is the floor that still justifies
  the complexity.
- Secondary signal: bytesSaved share of total read bytes — replay
  predicts up to 41%.

## Original AST-outline design — shelved, not deleted

The sections below remain for the record. If a future scan shows
exploration patterns shifting toward large TS codebases (or md/py
outline formats prove cheap — regex headers for markdown, class/def
lines for python), this direction can be re-proposed. Neither justifies
the effort today.

---

## Original problem statement (AST direction)

## Problem

Read-dedup targeted *repetition* and found almost none (1.4%). The actual
mass is *first-time read volume*: when the model explores an unfamiliar
file it reads whole bodies, but for exploration it usually needs the
structure — what exists here and where — plus one or two small ranges in
full. The rest of the bytes ride in context forever.

## Core design decision: outline is a map, not a replacement

The read tool already supports bounded ranges and the system prompt
already teaches bounded reads. What it lacks is a cheap way to know
*which* range to read. An AST outline is exactly that missing table of
contents. Therefore:

**Proposal: keep one `read` tool, add opt-in `outline=true` parameter.**

| Alternative | Rejected because |
| --- | --- |
| Replace read content with outline automatically above size N | Violates prime directive — the model cannot verify correctness of what it never saw; silent information loss on read is how hallucination gets architected *in* |
| New separate tool (`outline`) | More tool surface, more description tokens riding in every session; the model must learn a second tool for one operation |
| Outline prepended to every large read | Pays outline cost even when caller greps first and reads a known narrow range — the common case |

Opt-in keeps the model in control: when it knows it is exploring, it asks
for the map; when it knows the target lines (grep hit, edit context), it
reads them directly at full fidelity.

## Outline format sketch

For a TypeScript file:

```
src/extensions/read/read.ts — 206 lines, 5.1KB
  L14  type ReadOutcome = { body, totalLines, visibleStart… }
  L42  function buildReadRange(start?, end?): ReadRange
  L67  function readFile(absolutePath, range): Promise<ReadOutcome>
         L98  helper: stripBom(text)
  L120 export function renderLines(…)
```

One line per symbol: kind, name, line number, signature only (no bodies,
no comments). Indentation shows nesting. Target ≤5% of file bytes for a
typical module; Google's 90% figure is the upper bound on large files.

## Language coverage decision — the scoping risk

A tree-sitter multi-language pipeline is effort L and a dependency
rabbit hole. Scoping decision needed:

- **Phase 1: TypeScript/TSX only** via the TypeScript compiler API
  (`ts.createSourceFile`, no typechecker — cheap, syntax-only). This repo
  is 100% TS; most user repos in our usage are TS/JS-heavy.
- Non-TS files: `outline=true` falls back to a dumb structural outline
  (indentation-based headers: lines matching `/^(export )?(async )?(function|class|const|interface|type) /` via regex) or refuses with a
  clear note. Regex fallback is honest about its own blindness (batch-2
  guideline 4: no weak verification pretending to be strong).
- Python/Go/Rust support: only if measurement shows the feature earning
  its keep in phase 1.

## Hard problems that decide feasibility

1. **Stale-outline risk.** The read tool reads from disk per call, so an
   outline is generated fresh each time — no cache invalidation problem
   like dedup had. BUT the outline is *derived* information; if the parser
   mis-parses (syntax errors mid-edit, exotic syntax), the model gets a
   wrong map. Mitigation: parse failure falls back to plain read with a
   visible note, never silently.
2. **Signature fidelity.** A function's types ARE content for a consumer.
   `function f(a: Foo): Bar` in the outline is usually enough, but
   overloads, generics constraints, and conditional types can be the
   actual answer to the model's question. Open question: include full
   signature text (longer outlines) vs truncated-at-N-chars.
3. **Types/interfaces dominance in TS.** In type-heavy files (schema.ts,
   api types) the type body IS the content — an outline of
   `type X = {…40 fields…}` saves nothing if the model then reads the
   body anyway. Decision: include type/interface bodies inline up to K
   lines? Or accept that type-heavy files get poor ratios?
4. **Round-trip cost.** If the model reads an outline and then reads 4
   ranges anyway, total tokens can exceed one full read. The feature only
   wins when outline + subset-reads < full read. This is the central
   measurement question — not hit rate.

## Measurement plan (pre-registered, learned from dedup)

Before implementation, instrument nothing — the baseline already exists
in journals: measure what fraction of read-tool calls in recent sessions
were *exploration-shaped* (full-file or large-range reads of files never
before read in the session, in TS files) vs *targeted* (narrow ranges).
This tells us the addressable share before writing code. If
exploration-shaped reads are under ~20% of read bytes, stop here.

If built, the keep/remove metric is: **bytes-to-answer ratio** — total
read bytes consumed per completed exploration task, compared against the
pre-feature journal baseline. Removal criterion registered in advance:
if after 2 weeks of real use `outline=true` calls are under 10% of reads
on outline-eligible files, or net byte savings are under 15%, remove the
parameter.

Implementation cost estimate: M (parser harness + format + fallback +
tests). Parser latency budget: outlines must generate in <50ms for a
2,000-line file or the feature costs speed to save tokens.

## Open questions for the user before implementation

1. Approve the measurement-first gate (journal analysis of
   exploration-shaped reads) before any code?
2. TS-only phase 1 acceptable, or is multi-language a hard requirement
   (usage outside this repo matters)?
3. Should the outline include type/interface bodies inline (better
   fidelity, worse ratio) or signatures only?
