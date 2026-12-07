# Team — hd-agent

## Roster
| Role | Agent CLI | Model | Effort | hc template |
|---|---|---|---|---|
| lead | claude | opus | medium | — |
| coding (scoped) | hd-agent (hdwebsoft-proxy) | deepseek-v4-1-flash | — | hd-agent-dev |
| coding fallback 1 (only if agy reports status) | agy | gemini 4 neon | — | hd-agent-dev-agy |
| coding fallback 2 | claude | sonnet | medium | hd-agent-dev-claude |
| coding (hard: migration, perf, concurrency…) | claude | opus | medium | hd-agent-dev-hard |
| design / review / image input | claude | opus | high | hd-agent-design |
| hardest problems (per round) | claude | fable | medium | hd-agent-fable |

## Limits and paths
- Teammate limit: 5
- Worktree root: /Users/tuongnguyen/.herdr/worktrees/hd-agent · reports: /Users/tuongnguyen/.herdr/worktrees/hd-agent/reports/
- Naming: hc `hd-agent.<kind>.<slug>`, branch `hd-agent/<kind>/<slug>` (see skills/team-orchestration/references/rounds.md)
- Watchdog: none

## Standing owner requests
- 2026-12-07 — workers prefer hd-agent DeepSeek; merge to local main and push, no PR.
