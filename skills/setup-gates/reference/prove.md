# Step 6 — prove by inversion

A gate is proven on this host only when it was seen to go red on its own planted
defect, with its own message, and seen to go green again once the defect was gone. An
exit code alone proves nothing: a gate that crashes also exits non-zero.

## Which gates, and which recipe

The recipes are in the repo-gates checkout. They are read at run time and never
copied into this skill. Each manifest row with `"gate": true` is one gate. Its
installed path is its `payload` path, with one exception: `hooks/block-owed-verification.sh`
installs as `.claude/hooks/block-owed-verification.sh`.

```sh
node -e 'const fs=require("fs");const rows=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).filter(r=>r.gate);
const at={"hooks/block-owed-verification.sh":".claude/hooks/block-owed-verification.sh"};
for(const r of rows){const p=at[r.payload]||r.payload;console.log((fs.existsSync(p)?"installed ":"absent    ")+p.padEnd(46)+(r.prove?"prove":"unproven: "+r.unproven))}' "$REPO_GATES_DIR/payload/MANIFEST.json"
```

- `absent`: its layer or part was not installed. In the receipt it goes with the
  skip reason from step 1 or 2, not as a gate.
- `installed … unproven: <reason>`: the receipt line is `installed, unproven:
  <reason>` with the manifest's reason.
- `installed … prove`: run its recipe below.

To match a row of the gate run (`NAMES` in `scripts/gates.sh`) to its manifest row,
use the script its command runs (`node scripts/check-temp-dirs.mjs` is
`scripts/check-temp-dirs.mjs`). `slop-check` is `tools/oxlint/anti-slop/index.ts`.
`e2e-discovery` is `scripts/e2e-integrity.sh`. `scripts/check-gates.sh` is the
pre-push check. `tests/drift-referents.test.ts` is the `drift-referents` row, and it also runs
inside `test` when the host's vitest include reaches `tests/`. A row whose command runs no
repo-gates file (`dedupe-check`, `biome-check`, `type-check`, `test`, `build`) is the host's own gate. Report it
under "host gates", not proven here. Three such rows are proven all the same,
because they are the ones repo-gates adds for a tool it found
(`prettier-check`, `oxfmt-check`, `oxlint-check`): their recipe is the table under
"Per recipe" below, and their manifest row does not exist.

Print one recipe:

```sh
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).find(r=>r.payload===process.argv[2]);console.log("plant:     "+r.prove.plant+"\nexpectRed: "+r.prove.expectRed)' "$REPO_GATES_DIR/payload/MANIFEST.json" scripts/check-temp-dirs.mjs
```

Each plant is prose. Where it names a repo-gates test (`(test/board.test.js)`), read
that test in `$REPO_GATES_DIR/test/` for the exact mechanics before planting. Write
down what you planted, in a sentence, for the receipt.

## The throwaway clone

Never the host checkout. Never `git worktree add` either: a linked worktree shares
the host's branches, its `core.hooksPath` (bd's shims) and, for bd, its database,
so a planted board row would land in the real board. A clone shares none of those:

```sh
BASE="$(git rev-parse HEAD)"; P="$(mktemp -d)/prove"
git clone -q --no-local "$(git rev-parse --show-toplevel)" "$P" && git -C "$P" remote remove origin
cd "$P" && <frozen>
bd init --prefix prove --non-interactive --skip-hooks     # board layer only: an empty database of the clone's own
```

`BASE` is read BEFORE `bd init`, on purpose: `bd init` commits (it reformatted
`.claude/settings.json` in the dry run), so the clone's HEAD is already BASE plus one
commit afterwards. The first reset below puts the clone back on BASE.

If `<frozen>` fails, read the error it printed and report that error. A lockfile that
does not match `package.json` is one cause: npm ci says `EUSAGE` and that the files are
not "in sync", pnpm says `ERR_PNPM_OUTDATED_LOCKFILE`, yarn 1 says the lockfile "needs to
be updated", bun says the "lockfile is frozen". An ignored build script on pnpm is
another cause and is not a lockfile mismatch: pnpm 11.29.0 and 12.12.0 exit 1 with
`ERR_PNPM_IGNORED_BUILDS` (see preflight.md). Report the error you read as a host
finding, whichever cause it is. Every recipe that needs a package is then
`installed, unproven: the clone could not install the locked dependencies`.

The clone has only the branch the host was on. A recipe that says "on main" or
"merged into main" first needs `git switch -q -C main "$BASE"` (the board gates
judge the branch named `main` strictly).

The clone HAS git hooks. A clone copies neither `core.hooksPath` nor `.git/hooks`,
but the install may run lefthook's postinstall, which writes `pre-commit`, `commit-msg`,
`pre-merge-commit` and `pre-push` into the clone's `.git/hooks`. Whether it did depends on
the package manager and its settings (see preflight.md): look in the clone's `.git/hooks`
before you rely on either answer. If lefthook's hooks are there, a commit there runs
the host's biome fixer and oxlint, and carries a `Hook-Receipt`;
a plant the hooks refuse is refused (the anti-slop plant is blocked by the
pre-commit `slop` job, and the review-undone merge by the pre-merge-commit). The `slop`
job is there only where the config loaded the anti-slop plugin when init ran, or after step 4
added it by hand. Take a host whose own oxlint config did not load the plugin. There, before step 4
merged the keys, the plant is COMMITTED with the hooks on (measured on npm and on pnpm hosts).
After the keys are merged, the host's own `oxlint:` job can refuse it too, so a refusal
alone does not prove the `slop` job. Run
this recipe after step 4, and if the `lefthook.yml` `pre-commit` block has no `slop:`
job, record `installed, unproven: no pre-commit slop job` for the hook and report the gate
itself, which is proven by `gates`, not the hook. Let that happen
where it proves the gate. Exactly one recipe needs an unhooked commit: the
hook-receipts plant, whose defect IS a commit without hooks. For that plant, and only
that one, `git commit --no-verify` is permitted, ONLY inside the throwaway clone,
never in the real checkout. Every other plant is committed with the hooks on, or kept
staged (the anti-slop plant stays staged: the pre-commit would refuse to commit it; the
prettier, oxfmt and oxlint plants stay staged too: the two formatter hooks rewrite a committed plant, and the rule is the same for all three rows).
If they are not there, no commit is hooked: a recipe whose plant only the hooks refuse is
`installed, unproven: the clone has no lefthook hooks`. Two hosts have no hooks in the
clone by design: pnpm with `allowBuilds:` `lefthook: false` (the change the installer's
note names), and npm with `ignore-scripts`. On both, the postinstall does not run. So the
two hook refusals are not exercised there: the pre-commit refusing the anti-slop plant,
and the pre-merge-commit refusing the review-undone merge. The gates themselves are still
proven by their own runs. Write the two refusals under `owed:` in the receipt as not
exercised: the clone has no lefthook hooks. Prove one gate at a time, by running
that gate's own command, not the whole set, unless the recipe says otherwise. Between
recipes, go back to the start:

```sh
git -C "$P" reset -q --hard "$BASE" && git -C "$P" clean -fdq
```

(`clean` without `-x` keeps `node_modules` and the clone's bd database. Board rows
made by one recipe are still there for the next, so `bd close <id>` each row you
created before the reset. Otherwise `board-sync` on main is red against the reset
snapshot, for a reason that is not the recipe's.)

## Per recipe

1. Run the gate on the clean clone and keep its verdict: `ok`, or a last line
   beginning `SKIP:`. If it is already red there, nothing that follows proves
   anything, because the message may predate the plant. Record `installed,
   unproven: red before the plant: <its first error line>`. That is also a host
   finding, which step 7 will hit.
2. Plant the defect as the recipe says. Commit it only if the recipe says committed,
   tracked or merged. A staged file is already tracked for `git ls-files`.
3. Run the gate, output to a file, and check exit and message:

   ```sh
   node scripts/check-temp-dirs.mjs > "$P.out" 2>&1; echo "exit $?"
   node -e 'const fs=require("fs");const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).find(r=>r.payload===process.argv[2]);const t=fs.readFileSync(process.argv[3],"utf8");console.log(t.includes(r.prove.expectRed)?"red-seen":"NOT red-seen: expected "+JSON.stringify(r.prove.expectRed))' "$REPO_GATES_DIR/payload/MANIFEST.json" scripts/check-temp-dirs.mjs "$P.out"
   ```

   Red-seen needs BOTH a non-zero exit and `red-seen`. A non-zero exit without the
   message means the plant hit something else: `installed, unproven: the planted
   defect failed with exit <n> but not with "<expectRed>"`.
4. Reset (above) and run the gate again. Green-seen, for a gate run directly, means
   exit 0, the gate's own measuring line, and a last line that is not `SKIP:`. `ok` is
   what `scripts/gates.sh` prints for such a run, not what every gate prints:
   `scripts/check-breakpoints.mjs` prints `breakpoints: <n> place(s) …` and
   `<exec> oxlint` prints no output of its own on green (exit 0; a launcher such as
   yarn 1 may add lines), and the receipt
   says "exit 0 plus the measuring line" for them. A last line `SKIP:` with exit 0 is NOT
   green: it measured nothing. The gates that read `SKIP` on a
   reset tree have their own green, below.
5. Receipt line: `<gate> <installed path> red-seen, green-seen (planted: <sentence>)`.

Notes for the recipes that are not a plain gate run:

- `prettier-check`, `oxfmt-check` and `oxlint-check` run the host's own tool over the
  whole tree, so there is no manifest row: the plant and the red line are this table.
  Run `bash scripts/gates.sh` in the clone (committed, the install already formatted by
  step 3, so the clean reading is `ok`), write the plant file with the plant content
  and stage it with `git add`, run the set again, and look for BOTH
  `gates FAILED at '<gate>'` and the red line. Do NOT commit the plant, in any of
  the three rows. The prettier and oxfmt pre-commit hooks run their fixer on the
  staged files and stage the result (`stage_fixed: true`), so a committed plant of
  those two rows is already formatted, and the gate stays `ok`: that proves nothing.
  The oxlint fixer keeps `debugger;`, so that row is red either way. The rule is the
  same for all three rows, so the recipe stays one rule. The gate reads the working
  tree, so a staged plant is enough. Put the plant under `src/`, or in any other
  directory the host's ignore files do not exclude. Replace `<file>` with a name no
  tracked file has. Reset with `git rm -f <plant file>`: the index and the tree are
  clean again, and the gate is `ok`.

  | gate | plant file | plant content | red line |
  |---|---|---|---|
  | `prettier-check` | `src/<file>.ts` | `export const planted  =   {a:1}` | `[warn] src/<file>.ts` |
  | `oxfmt-check` | `src/<file>.ts` | `export const planted  =   {a:1}` | `Format issues found in above 1 files` |
  | `oxlint-check` | `src/<file>.ts` | `debugger;` | `eslint(no-debugger)` |

  The oxfmt line says `1 files` only when the rest of the tree is already formatted:
  if the clean reading was not `ok`, that is the finding, not the plant. For
  `oxlint-check`, a host config that turns `no-debugger` off needs a plant that breaks a
  rule the host keeps on; a gate that stays green on a plant the config permits is the
  config, not the gate. `oxlint-check` runs `oxlint --deny-warnings`: bare `oxlint`
  exits 0 on a warning, and every rule oxlint turns on by itself is one.

- `hooks/block-owed-verification.sh` is a Claude Code hook, not a gate row. Plant a
  tracked doc line that begins with two asterisks and `VERIFY-OWED`, then feed the
  hook a `git push` payload. Red is exit 2 with the message on stderr:

  ```sh
  printf '**%s\n' 'VERIFY-OWED planted by the prove step' > docs/owed.md && git add docs/owed.md
  printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git push"}}' | CLAUDE_PROJECT_DIR="$P" .claude/hooks/block-owed-verification.sh > "$P.out" 2>&1; echo "exit $?"
  ```

- `scripts/check-hook-receipts.mjs`: the plant is a commit with hooks switched off:
  `git commit --no-verify` after the install commit (the cutoff), in the clone only.
  Run the gate, then reset.
- `scripts/check-gates.sh` and `scripts/gates.sh`: these run the whole set
  (`bash scripts/gates.sh`). For `check-gates.sh` the order is: stamp first
  (`bash scripts/gates.sh` on the clean clone, committed, so the stamp names HEAD), then
  take the clean reading (`bash scripts/check-gates.sh`, expect `ok`), then plant. Run
  bare on a clone that was never stamped it prints `no gate stamp` and exits 1, which
  is not "red before the plant" but a missing first step. In the clone, `board-sync` compares with the clone's own
  empty database, and the host's gates (`type-check`, `test`) need the clone's
  `node_modules`.
- `scripts/check-ci-skips.mjs`: the plant needs a gate row that does not exist yet. Add
  one in the clone's `scripts/gates.sh`: its name to `NAMES` and its command to `CMDS`,
  at the same position (`NAMES=(browser-check …)`, and `"node scripts/check-browser.mjs"`
  as the first entry of `CMDS`), beside the planted script with the `@playwright/test`
  import. Reset by restoring `scripts/gates.sh` and removing the script.
- `scripts/check-baseline-commits.mjs`: the plant seeds a baseline that the host has. Pick it
  from the layers installed. With the drift layer, use
  `node scripts/check-breakpoints.mjs --write --raise-baseline`. With the board layer, use
  `node scripts/check-review-undone.mjs --write --raise-baseline`, which also seeds an
  empty set. Any other baseline that the gate's inventory lists works with the `--write` of its
  owning gate. On a branch, make one empty commit, seed, commit, then squash-merge the branch
  into main. Green: run the same `--write` without `--raise-baseline` on main, commit, and
  expect exit 0.
- `tools/oxlint/anti-slop/index.ts` needs oxlint and `@oxlint/plugins` installed in
  the clone. Its message comes from oxlint, run by `<exec> oxlint`.
- The gates whose reset state is `SKIP:` (measured nothing), and the variant each needs
  so that green is an `ok`. Plant and expectRed are the manifest's:
  - `scripts/check-lane-pending.mjs`: plant a tracked `docs/lanes/<name>.md` with a
    line `runtime: PENDING`. Green: do not reset; write the number (`runtime: 12s`) and
    run it again, expecting `ok … 1 tracked lane doc(s)`.
  - `scripts/check-breakpoints.mjs`: first make a tree with something to hold: commit
    a `src/<file>.css` with one `@media (min-width: 640px)`, run
    `node scripts/check-breakpoints.mjs --write --raise-baseline`, commit the baseline
    and take that commit as this recipe's start (expect `ok`, 1 place held). Give the
    `.css` file a name that no tracked file has when case is ignored. The manifest's
    `app.css` is the Vite template's `src/App.css` on a file system that ignores case
    (the macOS default): writing it overwrites that file, and the recipe sees a false red.
    `src/responsive.css` worked on such a host. Plant a
    tracked `src/<file>.js` with `matchMedia('(min-width: 640px)')`. Green: `git rm`
    the plant, so the held baseline is back, expecting `ok`. A bare reset to BASE
    reads `SKIP`.
  - `scripts/check-review-undone.mjs`: plant a `docs/reviews/<name>.md` whose bullet
    under `## Left undone` has no disposition, on a branch merged into `main` (the
    real pre-merge-commit hook refuses that merge: that is the gate working; run the
    gate in the merge state, or on a commit made on main). Green: add
    `-> fixed: <path> "<text>"` to the bullet and expect `0 undisposed`; a reset
    reads `SKIP`. The `<path>` must be a tracked file. The `<text>` must be at least 12
    characters long, hold no double quote, and occur exactly once in that file
    (`MIN_ANCHOR` in the script). A shorter or repeated text is refused, and the gate stays red.
    The same floor holds for a `-> board:` phrase and a `-> dismissed:` reason.
  - `scripts/check-parked-items.mjs`: an empty board reads `SKIP`. Run the `bd` commands
    in the clone. First give the board one row that has a condition:
    `bd create --title row --labels board --metadata '{"board.what":"a measured gap","board.default":"leave it","board.cost":"it stays","board.condition":"after:2099-01-01"}' --json`
    (note the `id`). Then `node scripts/board-sync.mjs --write` and commit, then
    `node scripts/check-parked-items.mjs --write --raise-baseline` and commit. Take that
    commit as this recipe's start (expect `ok … 1 open board rows`). Plant:
    `bd update <id> --metadata '{"board.condition":""}'`, then `board-sync.mjs --write` and
    commit (red: `gained a row with NO CONDITION`). Green: set the condition back with the
    same `bd update`, sync, commit, and expect `ok`. This is the inversion that
    test/board.test.js runs.
  - `scripts/check-red-arms.mjs`: plant two tracked specs (`tests/e2e/*.spec.ts`, or the files the host's Playwright `testDir`/`testMatch` name) and a record
    for only one; empty `scripts/red-arm-allowlist.json`. Green: record the other
    spec's arm with `scripts/record-red-arm.mjs` under the lease (how:
    [seed.md](seed.md)), commit the record, expect `ok … red-arm entr(y/ies)`. This
    needs Playwright and browsers; without them it is `installed, unproven`.
  A recipe that has no such variant and prints `SKIP:` on its clean run (step 1 of
  "Per recipe") is `installed, unproven: its clean state skips and no variant was
  run`, not passing.
- `scripts/check-e2e-freshness.mjs` reads the stamp `bash scripts/e2e-full.sh`
  writes. Without browsers and a dev server it can only be proven with the stamp the
  recipe's test writes by hand. Say which you did.

A recipe this machine cannot run (no browsers, no oxlint, no bd) is `installed,
unproven: <what is missing>`. Never mark it as passing.

When done: `cd` back to the host and `rm -rf "$(dirname "$P")"`. The host's
`git status --porcelain` must still be empty.
