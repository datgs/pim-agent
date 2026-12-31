# Conflicts between rounds

Git reports two branches editing the same lines. It says nothing when they disagree about a **contract** (a signature, return value, API
field, column, error, default or business rule that other code uses): one round changes `price(cents)`, another adds a new caller of
the old form, both are green alone, the rebase is clean, and main is broken. Worktrees do not prevent this. Three things do: the plan shows
who changes what, a change is announced exactly, and branches land one at a time on a checked result.

## Before opening rounds: compare intents

Fill **Outcome**, **Changes** and **Relies on** for every round ([rounds.md](rounds.md#the-plan)), then compare each pair that would run together:

| Found | Do |
|---|---|
| Two outcomes cannot both be true | Ask the owner. Open neither round before the answer |
| One round's Changes is in another's Relies on | Fix the new contract under Decisions and quote it in both briefs. The round that changes it lands first |
| Both rounds change the same contract, or fix the same failure | One round |
| A round goes around a rule another one adds (a direct write that skips a cache clear) | Put the rule in both briefs, with a test that crosses the two |
| Both need the next number or a shared resource (migration, port, test DB) | The lead assigns it in the brief |

## While rounds run: announce the exact change

Every brief says: "Need to change what existing code returns, raises, accepts or means, and the brief does not ask for it → stop and
tell the lead first." On such a message the lead decides, records it under Decisions, and at once sends every running round that relies on it:

> Contract change: `get_customer()` returned a customer or raised `NotFound` → now returns `None` when missing. On main at `<sha>`. In your round: `<file or call>`. Reply with the commit that handles it, or why it does not affect you.

Not landed yet → name the branch and commit instead of main. Old form, new form, commit, where it matters: a warning without these ("someone is editing customers") does not help. Messages go
through the lead; teammates do not negotiate contracts with each other.

## Landing: one branch at a time, by the lead

Teammates commit and report; they do not merge. With the teammate idle, the lead lands its branch from the round's worktree, producers first:

```sh
git rebase main          # text conflict → see below
<landing check>          # slow → run it in an hc terminal
git -C <repo root> merge --ff-only <project>/<kind>/<slug>   # refused → main moved, start again at the rebase
```

- **The landing check runs on every landing where main moved since the round's last green run**, including clean rebases and branches that
  share no files: that is the case Git cannot see. It is the typecheck and build of the affected packages and everything that depends on them,
  the round's quick tests, and the tests of already landed rounds that share a contract with it. No e2e, VM or eval; those stay in the
  check round. The command is in the project team file (`Landing check:`).
- After `--ff-only`, main is exactly the tree that was checked.
- Another round is waiting for a contract → its producer commits the contract and its callers first, reports, and waits; land that commit
  the same way, skip the close, and tell the waiting round to rebase.
- Red → main has not moved. Send the round back with the failure and the commit it clashes with, and land the next branch meanwhile.

## Resolving a text conflict

The round's teammate resolves it, not the lead. Send it both intents: the other round's Outcome and commit, and its own. The result does
both, with a test for each; taking one side of the block whole drops the other round's work. If both cannot hold →
`git rebase --abort`, and the two outcomes go to the owner.

## At the end of the batch

Give the reviewer or check round every round's Outcome line and the merged diff, and ask for each one: is it still true on main? Landing
one round can quietly undo another, and each round's own tests do not show it.

## Sources

[Passes Alone, Fails Together](https://arxiv.org/abs/2609.25396) (clean merges that break; exact messages recover most) ·
[NP-Bench](https://arxiv.org/abs/2610.07261) (plan scopes and merge order up front; vague warnings do nothing) ·
[CooperBench](https://arxiv.org/abs/2601.13295) (agents talking to each other cuts text conflicts, not failures) ·
[ParallACT](https://arxiv.org/abs/2611.00314) (contradictory tasks) ·
[Cursor](https://cursor.com/blog/scaling-agents) (locks held too long, so none here).
