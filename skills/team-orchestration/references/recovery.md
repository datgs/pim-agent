# Recovery (crash, compact, new machine)

1. Confirm the project (repo root). Read the team setup in `~/.config/team-orchestration/`, then the plan: "resume here", Decisions, the round list.
2. `hc ls` (keep only terminals labelled `project=<project>`), `git worktree list`, `git worktree prune`,
   `git branch --list '<project>/*'`; delete branches already merged.
3. New machine → templates missing: recreate `<project>-<role>` from the roster with this machine's paths
   ([agents.md](agents.md), section Templates).
4. Lost reports → recover from the session transcript (`~/.claude/projects/<project>/<session>.jsonl`) or ask live teammates.
5. Reopen an unfinished round with a new session on its old worktree (committed code survives) or a fresh worktree from main.
6. For `/compact`, pass a focus line naming the plan sections to reread and the running rounds.
