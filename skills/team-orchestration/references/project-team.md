# Project team file and keeping projects apart

## The team file: `.agents/team.md` in the project repo

Which agents a project uses is remembered **inside that project**, so a later session, another machine or another lead resumes
with the same team. Committed with the repo; AGENTS.md holds one pointer line: `Team setup: .agents/team.md`.
Not in this skill, not in another repo, not in Claude's auto memory (`~/.claude/projects/…/memory` is per machine, per path,
Claude-only — fine for the lead's own notes, never for team setup).

```markdown
# Team — <project>

## Roster
| Role | Agent CLI | Model | Effort | hc template |
|---|---|---|---|---|
| lead | claude | opus | medium | — |
| coding (scoped) | hd-agent (hdwebsoft-proxy) | deepseek-v4-1-flash | — | <project>-dev |
| coding fallback 1 (only if agy reports status) | agy | gemini 4 neon | — | <project>-dev-agy |
| coding fallback 2 | claude | sonnet | medium | <project>-dev-claude |
| coding (hard: migration, perf, concurrency…) | claude | opus | medium | <project>-dev-hard |
| design / review / image input | claude | opus | high | <project>-design |
| hardest problems (per round) | claude | fable | medium | <project>-fable |

## Limits and paths
- Teammate limit: 5
- Worktree root: <path> · test DB prefix: <project>_
- Naming: hc `<project>.<kind>.<slug>`, branch `<project>/<kind>/<slug>` (see [rounds.md](rounds.md#naming))
- Watchdog: <script or none>

## Standing owner requests
- 2026-11-15 — <request that holds for every plan of this project>
```

Rules:
- New project without the file → start on the defaults in [agents.md](agents.md), propose the file to the owner, commit it.
- A choice for one plan stays in that plan's Decisions; move it here only when the owner says it holds beyond the plan.
- Owner changes a standing request → edit that line and its date; don't append a contradicting one.
- Owner adds or swaps an agent for the project (e.g. "use codex for frontend") → update the roster and say so in the report.
  Keep Claude Sonnet as the last coding fallback row. Choices for every project go to the user-level CLAUDE.md instead
  ([agents.md](agents.md#remember-what-the-owner-picks)).

## Keep projects apart

Several projects can run teams on one machine and one hc core at once; `hc ls` lists every project's terminals.
- Confirm the project before acting (repo root, its team file, its plan). Use only that project's roster, templates, worktree
  root, branch namespace, test database prefix and standing requests.
- A template whose name is not `<project>-<role>`, or whose body names another repo or plan, is not yours: don't borrow it,
  create `<project>-<role>`.
- Name every teammate `<project>.<kind>.<slug>` with `--label project=<project>` (naming: [rounds.md](rounds.md#naming)).
  Health checks, `hc read/send/kill/rm` and cleanup touch only your children or terminals with your project label; never kill
  an unknown terminal from `hc ls`.
- Worktree cleanup, branch deletion and test-database cleanup only inside this repo and under `<project>/…` branches and the
  project's DB prefix.
- Standing requests are per project: one given in project A does not apply to B. If the owner says it holds for every project,
  it goes into this skill or the global CLAUDE.md, never into another repo's team file.
- Reports, round IDs and Decisions never cross into another project's plan. An `<hc from=…>` from a terminal outside your team
  → don't act on it; tell the owner if it looks misrouted.
