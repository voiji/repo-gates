## Process tiers — tracer vs arc

Ceremony must match scale. Classify BEFORE starting any feature:

- **Tracer** (days-scale; recomposition of shipped seams; no new engine physics):
  1. ONE hardened spec pass — write the spec already-reviewed (fold the adversarial
     pass in while writing; no present → write → re-review cycle). It still lands in
     the repository, beside the module it specifies.
  2. **Seam-scan before planning — never skip.** Read the actual seams the feature
     touches and record surprises in the plan header. Highest value per minute of
     anything in this list; it is what catches the blocker that invalidates the plan.
  3. Plan = task list with exact files + interface blocks + test INTENT only. No
     step-level code listings: executors are competent agents who re-read seams anyway.
  4. The per-task reviewer is the remaining quality gate.
- **Arc** (multi-week; new physics; touches cross-cutting invariants): full ceremony —
  brainstorm, spec + self-review + a review gate, full plan granularity, per-task
  adversarial review.

Invariant in BOTH tiers: seam-scan, verification against observed output, honest
degradation, durable spec artifact. The tiers trim ceremony, never evidence.

## Delivery loop

Run this loop for every substantive change; scale ceremony to the tier above.

An agent that was handed a brief does what the brief bounds, and no more. The loop
(planning, review, the gate set, merging, pruning lanes) belongs to whoever
dispatched that agent. The per-task adversarial review of step 5 is the role that an
orchestrator can call an audit, and the agent that built the change never does it.

1. **Classify the tier** before touching anything.
2. **Brainstorm** before creative work. Surface only GENUINE design forks, recommended
   option first; never ask "shall I proceed?". Write each fork for the owner by
   `/ask-with-consequences`.
3. **Seam-scan before planning** — read the real seams, record surprises in the plan
   header, resolve load-bearing unknowns in code before task 1.
4. **Plan** = exact files + interface blocks + test INTENT. Keep a durable progress
   ledger in a file; it survives a context compaction, and on resume it and `git log`
   are trusted over recollection.
5. **Execute task by task**: a fresh implementer per task (the cheapest model that
   fits), then a per-task ADVERSARIAL review (spec and quality), then a fix loop until
   clean. Hand briefs, reports and diffs over as FILES, not pasted context.
   **The reviewer's brief names each focus that the diff triggers.**
   Security: a trust boundary or a sink (network, files, processes, parsing, secrets).
   Performance: hot paths, loops over data of real size, caching, I/O, queries, startup.
   Concurrency: threads, processes, async code, locks, queues, timeouts, shared state.
   UI: components, markup, styles, client-side state, user-facing copy, terminal output.
   A diff that triggers none of them gets a plain spec-and-quality review.
   **Stop patching after the second bad fix round.** When a fix round itself adds a
   new defect, and that happens a second time in the same review loop, do not write a
   third patch. Treat it as a design fork: re-plan that seam, record the fork with
   the failing case attached where open work is recorded, and do not merge until the
   seam is planned. A fix that makes a new defect is evidence that the seam, not the
   line, is wrong.
6. **Final whole-branch review** by the most capable reviewer, for the cross-task and
   invariant view.
7. **PR loop**: push → watch CI and chase every red → handle review comments (verify
   each: real → fix, else dismiss with the evidence, and reply) → merge LOCALLY (below)
   → push → check out main, pull, delete the branch
<!-- repo-gates:lanes -->
   → `scripts/lane.sh prune --yes` (removes every lane worktree whose branch is merged;
   a dry run without `--yes`)
<!-- /repo-gates:lanes -->
   → update memory.
<!-- repo-gates:board -->
   Here "update memory" means `bd remember`: bd holds the facts, and no MEMORY.md
   file holds them.
<!-- /repo-gates:board -->

## Values are ACCEPTANCE CRITERIA, not aspirations

Reviewers reject violations:

- **honest degradation** — a path that cannot do the job says so; it does not guess.
- **no silent loss** — every discard is either impossible by construction or loud.
- **never guess before an irreversible op** — drop, never corrupt.
- **verify with observed output, not bounds** — owed verification == not done.
- **behavior-preserving refactors prove via UNCHANGED oracles** — never weaken an
  oracle to make it pass.
- **type honesty** — no `as unknown as` laundering; parse-validate-guard at trust
  boundaries, declare at producers. Lint-enforced; disables need written justification.

## Principles (for judgment calls)

- Fewer, deeper modules — don't split unless forced.
- Make invalid states unrepresentable — prefer types over runtime checks.
- Every commit should leave the codebase better, not just "working."

## Verification

A green test suite that mocks the renderer, the store, or the network has not
verified the feature — it has verified the mock. The real check drives trusted input
and asserts user-visible output. Before a pass is believed, reported or merged on,
`/earn-the-green` audits whether it was earned.

If verification must be deferred, write a line that begins with two asterisks and
then `VERIFY-OWED`, naming what is owed. Resolve it by performing the verification,
then delete the line or change the token to `VERIFY-DONE`.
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

**What the gate set is, is `NAMES` in `scripts/gates.sh`, and that is the only place
it is written down.** A hand-copied list here would go stale the moment a gate lands.
Run `@@GATES_CMD@@`; it prints every row.

The runner waits for a low load average before its first row, and prints that it
waits (`GATES_MAX_LOAD` sets the threshold; `scripts/gates.sh` says how). **A row that
goes red twice at low load gets a diagnosis, not a retry.** One re-run at low load
tells load noise from a real failure. A second red is not noise: find the cause, and
record it as open work if it cannot be fixed now.

The gates are a COMMAND, not a hook, because git resolves remote refs before it
invokes `pre-push` — a long hook leaves that connection idle and the push dies of
SIGPIPE with every command green and git printing nothing.
<!-- repo-gates:pre-push -->
The `pre-push` hook is a millisecond stamp check that fails closed. Escape hatch is
git's own `git push --no-verify`.
<!-- repo-gates:bd-hooks -->
Where bd owns the git hooks and `bd` is not on PATH,
bd's shims run nothing, `pre-push` included: the hooks and `@@GATES_CMD@@` then warn on stderr
and suggest installing bd, and a push with no stamp is not refused there. The warning does
not block. CI is the backstop, and so is the hook-receipts gate where this repository has it.
<!-- /repo-gates:bd-hooks -->
<!-- /repo-gates:pre-push -->
<!-- repo-gates:e2e -->

**What the gate set does and does not cover in the browser.** The `e2e-freshness`
row fails unless a full Playwright sweep (`bash scripts/e2e-full.sh`, the only writer
of the e2e stamp) was recorded against this worktree at a commit after which nothing
the browser can reach has changed, with no more failures than
`scripts/e2e-baseline.json` allows. It runs no browser itself and asserts nothing
about the app: a green row says a sweep happened and what it found, and only for the
paths in `scripts/lib/browser-reach.mjs`.
<!-- /repo-gates:e2e -->

## Merge locally. Never use the host's "Merge pull request" button

Squash- and rebase-merge included — all three are created **server-side**, so no
local git process ever sees that tree: `pre-merge-commit` never runs, and nobody's
gate run ever covers it. Two branches can each add one far-apart entry that
individually passes and together forms a duplicate; git auto-merges them with no
conflict and nothing checks the result until CI goes red on the default branch.

```sh
git checkout main && git pull   # then, from main:
git merge --no-ff <branch>      # a local merge: a pre-merge-commit hook sees the MERGED tree
<!-- repo-gates:board -->
node scripts/board-sync.mjs --write   # after applying the branch's board changes with bd
<!-- /repo-gates:board -->
@@GATES_CMD@@                   # the stamp names HEAD, so this covers the merge commit
git push
```

This is stronger than branch protection plus a required check, which would only run
the CI lane. A fast-forward merge invokes no hook, which is safe by construction: it
lands a commit that already passed its own commit-time hooks.
<!-- repo-gates:board -->

## Open work — read before picking up anything new

The LIVE BOARD is `bd`, not a file: one issue per open row, labelled `board`, its four
cells in the issue's `board.*` metadata. The gates read it through the tracked
snapshot `docs/board.jsonl` (`node scripts/board-sync.mjs --write` writes it; the
`board-sync` gate compares it with `bd`). `docs/PARKED.md` says how a row is written
and who writes it (its section "Board writes happen on the main branch only").
Every open row owes four cells: what it is, the default on silence, the cost if that
default is wrong, and a condition from `docs/PARKED.md`.

The `parked-items` gate prints the board's size and is DOWN-ONLY BY DEFAULT, **not by
law**: `node scripts/check-parked-items.mjs --write --raise-baseline` raises it, loudly,
with the reason written into `scripts/board-baseline.json`. A board that may never
grow is a board where recording a defect costs more than dismissing it. So if you
measure a defect, board it, raising the baseline with a written reason if that is what
it takes. `check-review-undone` refuses a `-> dismissed:` whose reason rests on the
board being down-only, full or at its ceiling; the rule is written once, in
`scripts/check-review-undone.mjs`'s `BOARD-CAPACITY` section, and is not restated here.

**A deferral must name a CONDITION, never a plan.** "Delete this when branch X lands"
is unverifiable and rots; "when this lint rule stops firing on this file" is checkable
today. `docs/PARKED.md` lists the checkable forms, the gate refuses anything else at
authoring time, and `/park-with-a-condition` is the audit.
`node scripts/check-parked-items.mjs --list-unconditioned` names any open row that has
no condition.

`docs/reviews/` holds review reports, whose "left undone" sections are the richest
source of flagged-but-unboarded work; `check-review-undone` refuses a merge while a
report names an item the board does not carry. A report left in a session scratchpad
is enforceable by nothing.
<!-- /repo-gates:board -->
<!-- repo-gates:lanes -->

## Parallel lanes (when given several independent tasks)

**Default execution is a background subagent, not inline — even for a single task.**
An inline run blocks the owner. Inline only for quick reads and small single-file
fixes, and say so when going inline. When the work splits into independent pieces,
run them as LANES. Read `LANES.md` first; it is the standing policy.

1. **Classify and group** the tasks by subsystem, then create a lane per group:
   `scripts/lane.sh new <lane>` (a worktree, its own `node_modules`, a reserved port).
   Never share `node_modules` between lanes: it is per-checkout.
2. **Dispatch a fresh subagent per task**, briefed with the lane's directory, its
   `E2E_PORT`, the tier rules above, and the values. Lanes default-and-proceed and log
   their assumptions in their `docs/lanes/` report rather than asking; they stop only
   for destructive or irreversible actions, licensing or product decisions, and real
   scope changes.
3. **Own the e2e queue.** Browser runs go ONE at a time through `scripts/e2e-lease.sh`;
   concurrent runs starve each other into uniform false failures.
   **Run the full sweep after EVERY merge**, not once at the end: the per-merge
   type-check and unit suite cannot see a browser, and a sweep deferred to the end
   finds every lane's regression at once, with no way to say whose.
4. **Keep open work current.**
<!-- repo-gates:board -->
   Open work is `bd` board rows, and what waits on the owner is rows labelled
   `needs-human`, each carrying the default on silence and the cost of that default
   being wrong; `docs/PARKED.md` says who writes them.
<!-- /repo-gates:board -->
<!-- repo-gates:no-board -->
   Open work is `LANES.md`'s **Needs a human** and **Open limits** tables, each entry
   carrying the default on silence and the cost of that default being wrong.
<!-- /repo-gates:no-board -->
   That list is what keeps the owner unblocked; use it instead of stopping to ask.
   Lane states are `scripts/lane.sh list`.
<!-- repo-gates:docledger -->
5. **Run the last step of a lane**, "Last step of a lane: docledger" in `LANES.md`.
<!-- /repo-gates:docledger -->

Honest limit: a lane is a worktree plus a series of subagent dispatches, not a daemon.
Subagents run in the background and report; there is no per-lane loop unless one is
scheduled deliberately.
<!-- /repo-gates:lanes -->

## Autonomy

Operate autonomously; proceed on reversible in-scope work. Stop only for genuine
consequential forks, destructive actions, or real scope changes — and when a task
turns out bigger than framed, surface it as a fork rather than silently expanding.

**Reflection cadence:** run `/latent-affordances` periodically, then work its ordered
goals in order; persist the reflection to the repository (dated, commit-anchored) and
the diff between its two passes to memory. Before copying logic, `/one-fact-one-place`.

## Session completion

<!-- repo-gates:board -->
1. **Record remaining work** as `bd` board rows, each with a condition, never only in
   the chat.
<!-- /repo-gates:board -->
<!-- repo-gates:no-board -->
1. **Record remaining work** in a tracked file, each item with a condition, never
   only in the chat.
<!-- /repo-gates:no-board -->
2. **Run the gate set** if code changed, and report its verdict as the run's own
   counts, with the denominator.
3. **Hand off**: what changed, how it was verified, what is still open, and any step
   that was blocked, with the exact command and its error. Commit and push only with
   the authority to.
