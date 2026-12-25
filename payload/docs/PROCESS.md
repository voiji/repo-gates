## How work runs here

Scale the process to the change:

- **Small** (a fix or a feature that fits in one reviewable diff): make it, check the
  behavior that changed, run the gates. No spec, plan file or separate reviewer.
- **Large or risky** (several days, several modules, or a change to a trust boundary,
  stored data, concurrency or a public interface): follow `/delivery-loop`. It plans
  first and ends in one independent review.

An agent that was handed a brief does what the brief bounds, and no more. Review, the
gate set and merging belong to whoever dispatched it.

Proceed on reversible in-scope work without asking. Stop for destructive actions, real
scope changes and decisions that only the owner can make, and write those with
`/ask-with-consequences`. If a task turns out bigger than framed, say so; do not
silently expand it.

## Acceptance criteria

- **honest degradation** — a path that cannot do the job says so; it does not guess.
- **no silent loss** — every discard is either impossible by construction or loud.
- **never guess before an irreversible op** — drop, never corrupt.
- **observed output, not bounds** — a suite that mocks the renderer, the store or the
  network has verified the mock. Owed verification is not done.
- **refactors prove themselves on UNCHANGED oracles** — never weaken one to make it pass.
- **type honesty** — no `as unknown as` laundering; parse at trust boundaries, declare
  at producers. A lint disable needs a written reason.

If verification must be deferred, write a line in a tracked doc that begins with two
asterisks and then `VERIFY-OWED`, naming what is owed. Once it is performed, delete the
line or change the token to `VERIFY-DONE`.
<!-- repo-gates:verify-owed -->
`.claude/hooks/block-owed-verification.sh` refuses an agent's `git merge` or
`git push` while a tracked doc carries an active marker.
<!-- /repo-gates:verify-owed -->

## The gate set

```sh
@@GATES_CMD@@        # runs the gate set, stamps the commit
<!-- repo-gates:pre-push -->
git push             # pre-push confirms the stamp names HEAD
<!-- /repo-gates:pre-push -->
<!-- repo-gates:no-pre-push -->
git push             # no pre-push hook checks the stamp here: run the gates first
<!-- /repo-gates:no-pre-push -->
```

The set is `NAMES` in `scripts/gates.sh`; do not copy the list anywhere. The runner
waits for a low load average first. **A row that goes red twice at low load gets a
diagnosis, not a retry**: find the cause, or record it as open work.
<!-- repo-gates:pre-push -->
The `pre-push` hook is a millisecond stamp check that fails closed.
<!-- repo-gates:bd-hooks -->
Where bd owns the git hooks and `bd` is not on PATH,
bd's shims run nothing, `pre-push` included: the hooks and `@@GATES_CMD@@` then warn on stderr
and suggest installing bd, and a push with no stamp is not refused there. The warning does
not block. CI is the backstop, and so is the hook-receipts gate where this repository has it.
<!-- /repo-gates:bd-hooks -->
<!-- /repo-gates:pre-push -->
<!-- repo-gates:e2e -->

**What the gate set does and does not cover in the browser.** `e2e-freshness` runs no
browser. It fails unless a full sweep (`bash scripts/e2e-full.sh`) was recorded in this
worktree after the last change the browser can reach, with no more failures than
`scripts/e2e-baseline.json` allows.
<!-- /repo-gates:e2e -->

## Merge locally, not with the host's merge button

A server-side merge (squash and rebase included) makes a tree that no local hook and no
gate run ever saw. Two branches that pass alone can break together.

```sh
git checkout main && git pull
git merge --no-ff <branch>      # pre-merge-commit sees the merged tree
<!-- repo-gates:board -->
node scripts/board-sync.mjs --write   # after applying the branch's board changes with bd
<!-- /repo-gates:board -->
@@GATES_CMD@@                   # the stamp names HEAD, so this covers the merge commit
git push
<!-- repo-gates:lanes -->
scripts/lane.sh prune --yes     # removes every lane whose branch is merged
<!-- /repo-gates:lanes -->
```
<!-- repo-gates:board -->

## Open work — read before picking up anything new

The live board is `bd`: one issue per open row, labelled `board`. The gates read its
tracked snapshot `docs/board.jsonl`, which `node scripts/board-sync.mjs --write` writes.
`docs/PARKED.md` says how a row is written, by whom, and in which forms.

- **A deferral names a CONDITION that can be checked today, never a plan.**
  `/park-with-a-condition` is the audit.
- If you measure a defect, board it, even where that raises the baseline:
  `node scripts/check-parked-items.mjs --write --raise-baseline`, with the reason written
  into `scripts/board-baseline.json`. "The board is full" is no reason to dismiss one.
- Review reports go in `docs/reviews/`. `check-review-undone` refuses a merge while a
  report names an item the board does not carry.
- Facts worth keeping go to `bd remember`, and no MEMORY.md file holds them.
<!-- /repo-gates:board -->
<!-- repo-gates:lanes -->

## Parallel lanes (when given several independent tasks)

`LANES.md` is the standing policy. A lane is a worktree with its own `node_modules` and
port: `scripts/lane.sh new <lane>`.

- **Code changes happen in a lane**, so that the main checkout stays free for the owner.
  Do the work there yourself. Start background subagents only for independent, sizeable
  tasks, one lane each, briefed with the lane's directory and its `E2E_PORT`.
- Browser runs go ONE at a time through `scripts/e2e-lease.sh`, with a full sweep after
  EVERY merge: a sweep left to the end cannot say which lane broke it.
<!-- repo-gates:board -->
- What waits on the owner is a board row labelled `needs-human`, with the default on
  silence and the cost if that default is wrong. Use it instead of stopping.
<!-- /repo-gates:board -->
<!-- repo-gates:no-board -->
- What waits on the owner goes in `LANES.md`'s **Needs a human** table, with the default
  on silence and the cost if that default is wrong. Use it instead of stopping.
<!-- /repo-gates:no-board -->
<!-- repo-gates:docledger -->
- **Run the last step of a lane**, "Last step of a lane: docledger" in `LANES.md`.
<!-- /repo-gates:docledger -->
<!-- /repo-gates:lanes -->

## When you finish

<!-- repo-gates:board -->
Record remaining work as `bd` board rows, each with a condition, never only in the chat.
<!-- /repo-gates:board -->
<!-- repo-gates:no-board -->
Record remaining work in a tracked file, each item with a condition, never only in the chat.
<!-- /repo-gates:no-board -->
Report what changed, how it was verified (the gate run's own counts), what is still open,
and any blocked step with its exact command and error. Commit and push only with the
authority to.
