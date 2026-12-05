# repo-gates

One command to add a stamp-based pre-push gate, a merge-commit hook, and the
process spine that goes with them, to any JS/TS repo.

## Quick start

Run it from the root of a git repository that has a `package.json`:

```sh
npx repo-gates init           # or: bunx repo-gates init
```

That works once `repo-gates` is on npm. Until then, run it from the git repository. Pick one of these two ways.

Fetch it with npm:

```sh
npx --package=git+https://github.com/wporoslo/repo-gates.git repo-gates init
```

Or clone it and run the file:

```sh
git clone https://github.com/wporoslo/repo-gates.git ~/repo-gates
REPO_GATES=~/repo-gates
node "$REPO_GATES/bin/repo-gates.js" init
```

Start with `init --dry-run`. It prints the plan and writes nothing.

Safe to re-run. Nothing already present is overwritten without `--force`, every
skip is reported, and `--dry-run` prints the plan without writing.

Every run, `--dry-run` included, prints one `source:` line near the top: the commit of
the repo-gates checkout it copies the payload from, read when it runs (the checkout that
holds `payload/`, not the host's directory). `source: repo-gates <sha>`; with changes in
`bin`, `lib` or `payload` not committed, `source: repo-gates <sha> + <n> uncommitted
changes in bin, lib, payload` (the install still runs); for an npm package or a copy with
no `.git`, `source: repo-gates <version> (no git checkout)`; when git cannot give a sha,
`source: repo-gates <version> (no sha: <why>)`; when it gives the sha but cannot list the
changes, `source: repo-gates <sha> (changes unknown: <why>)`. A commit message or receipt that names the
repo-gates commit takes it from this line.

**Core by default; every other layer by its own flag.** A bare `init` installs
core only: the gate set, the stamp check, CI, lefthook, and the gates for
whichever linter and formatter the repo already has. Three more layers are
opt-in, and a detection never turns one on:

| layer | flag | what detection does |
|---|---|---|
| lanes-e2e | `--with-lanes` | with Playwright detected, adds its e2e parts; without it, `--with-lanes` still installs `lane.sh`, `git-guard.sh`, `e2e-lease.sh` and `LANES.md` and prints which parts it left out |
| board | `--with-board` | needs `bd` on the PATH and a `.beads` directory: without both the flag exits 1 and writes nothing |
| ai | `--with-ai` | none |

With no flag and a prerequisite present (Playwright, or `bd` and `.beads`), init
installs core and prints one line naming the flag that adds the layer. A re-run
keeps a layer already on disk without its flag and prints `<layer>: kept, found
<file>` (the marker: `scripts/e2e-lease.sh`, `scripts/board-sync.mjs`,
`.claude/skills/earn-the-green/SKILL.md`); a re-run never removes a layer. A kept layer keeps what is on disk and adds nothing that was not there: a host installed under the old defaults (Playwright, no `scripts/lane.sh`) gets no `lane.sh`, `git-guard.sh`, `LANES.md` or lane-first-guard hook from a no-flag re-run, and the line names them and `--with-lanes`.

## What is supported

`init` reads your lockfile to choose a package manager: bun, pnpm, yarn or npm. The `/setup-gates` skill refuses a repository that is not TypeScript on one of these four.

- **bun.** The skill ran end to end on a real bun host twice.
- **npm and pnpm.** npm 11.19.1 and pnpm 12.12.0 each ran the skill once, end to end, on a real host. Each run needed host edits that the skill did not name. Most of the causes were fixed afterwards and were not run again on a real host. Two are still open: wording defects in the skill's tailor step, and `npx` resolving a different package on npm hosts. Treat a surprise there as a finding.
- **yarn.** The skill has not run on a real yarn host. Its yarn rows are read from the installer's own table.
- **Measurements.** These are hand measurements, noted in comments of the installer and in the skill's preflight notes. They are not test results. The lefthook postinstall runs on npm 10 and 11, yarn 1.22.22 and bun 1.4.4. On pnpm 11.29.0 and 12.12.0 it is a blocked build script, and the install exits 1. pnpm 10.34.9 only warns.
- **What the tests do.** The tests build hosts for each manager as files and read what the installer prints. They do not run pnpm, yarn or bun.
- **GitHub Actions.** No repo-gates test has run the `gates.yml` workflow that the installer writes. A host finds out on its first push.
- **This repository's own CI.** The workflow `.github/workflows/test.yml` runs `npm test` on Linux and macOS with Node 22. It has not run yet. Until it does, the suite is known to pass on macOS only.
- **Operating systems.** The scripts need a POSIX shell. Windows is not a target.

## What the installer writes in your repository

`payload/MANIFEST.json` has one row for each file the installer can copy, with its layer. `init` prints each file it writes under `wrote:` and each edit under `host files:`. With `--dry-run` it prints the same lists and writes nothing.

The installer never replaces a file you already have unless you pass `--force`. The skill commits the install on its own branch. To undo the whole install, revert that commit and run `npx lefthook uninstall`.

To remove one piece, delete its files with `git rm`. Then delete its row in `scripts/gates.sh` and its job in `lefthook.yml`. The `init` report names the gate rows.

**Files that every install writes.** `scripts/gates.sh`, `scripts/check-gates.sh`, `scripts/lib/git-env.sh`, `scripts/lib/gate-names.mjs`, `scripts/check-ci-skips.mjs` and `.github/workflows/gates.yml`. Also `lefthook.yml`, unless you pass `--no-lefthook`. Where `lefthook.yml` exists, the installer adds only the top-level keys it lacks. To undo that, delete those keys.

**Files that depend on what the installer finds.**

- With `oxlint` and `@oxlint/plugins`: `.oxlintrc.json` and the `tools/oxlint/` folder. The folder holds `tools/oxlint/README.md` and `anti-slop/`. It holds `anti-slop/effect/` only where `effect` is a dependency.
- With vitest or Playwright: `scripts/check-temp-dirs.mjs`, `scripts/lib/git-env.mjs`, `scripts/lib/repo-root.mjs`, `tests/helpers/temp-dir.ts` (vitest) and `tests/e2e/temp-dir.ts` (Playwright).
- With `lefthook` as a dependency: `scripts/hook-receipt.sh`, `scripts/check-hook-receipts.mjs`, `scripts/hook-receipt-exceptions.json`, `scripts/lib/hook-receipts-selfcheck.mjs` and `scripts/lib/git-reachable.mjs`.
- With a ratchet baseline on disk, or with a layer that brings one: `scripts/check-baseline-commits.mjs`.

**Files that come with a flag.**

- `--with-drift`: `tests/drift-referents.test.ts`, `tests/drift-referents.vitest.config.ts`, `scripts/check-breakpoints.mjs`, `scripts/breakpoint-baseline.json`, `scripts/lib/ratchet.mjs`, `scripts/lib/repo-root.mjs` and `scripts/lib/git-env.mjs`. With the TypeScript compiler API it also writes `scripts/check-mirrors.mjs`, `scripts/check-test-clones.mjs` and `scripts/check-type-laundering.mjs`. It writes `scripts/test-clone-allowlist.json`, `scripts/type-laundering-allowlist.json` and `scripts/lib/ts-decls.mjs`.
- `--with-lanes`: `scripts/lane.sh`, `scripts/git-guard.sh`, `scripts/e2e-lease.sh` and `LANES.md`. With Playwright it also writes `scripts/e2e-integrity.sh`, `scripts/e2e-full.sh`, `scripts/e2e-environment.mjs`, `scripts/app-identity.mjs`, `scripts/app-identity.d.mts`, `scripts/e2e-baseline.json` and `scripts/check-e2e-freshness.mjs`. It writes `scripts/check-red-arms.mjs`, `scripts/record-red-arm.mjs`, `scripts/red-arm-record.mjs` and `scripts/red-arm-allowlist.json`. It writes `scripts/lib/browser-reach.mjs`, `scripts/lib/spec-set.mjs`, `scripts/lib/ratchet.mjs` and `scripts/lib/git-env.mjs`. It writes `docs/oracles/README.md` and `tests/e2e/lease-check.ts`.
- `--with-board`: `docs/board.jsonl`, `docs/PARKED.md`, `scripts/board-sync.mjs`, `scripts/board-baseline.json`, `scripts/check-parked-items.mjs`, `scripts/check-review-undone.mjs`, `scripts/review-undone-baseline.json` and `scripts/check-lane-pending.mjs`. Also `scripts/lib/board.mjs`, `scripts/lib/parked-evaluate.mjs`, `scripts/lib/parked-selfcheck.mjs`, `scripts/lib/md-fence.mjs`, `scripts/lib/ratchet.mjs`, `scripts/lib/git-env.mjs` and `scripts/lib/git-reachable.mjs`.
- `--with-ai`: `.claude/skills/earn-the-green/SKILL.md`, `.claude/skills/park-with-a-condition/SKILL.md`, `.claude/skills/one-fact-one-place/SKILL.md`, `.claude/skills/latent-affordances/SKILL.md` and `.claude/hooks/block-owed-verification.sh`. With the lanes layer also `scripts/hooks/lane-first-guard.mjs`. The `--with-verify-owed` flag writes the hook alone.

These files are in the manifest under other names. `ci/gates.yml` is `.github/workflows/gates.yml`. `hooks/block-owed-verification.sh` is `.claude/hooks/block-owed-verification.sh`. `skills/<name>/SKILL.md` is `.claude/skills/<name>/SKILL.md`. `docs/PROCESS.md` is the process section in `CLAUDE.md` (or the file you give to `--doc`). `hooks/lefthook-chain.sh` is the chained hook, written where bd owns the hooks. `memory/MEMORY.md` is never written: the installer prints where it goes.

**The process section.** `--with-ai` writes it into `CLAUDE.md`, or into the file you give to `--doc`. It sits between the lines `<!-- repo-gates:process -->` and `<!-- /repo-gates:process -->`. To remove it, delete those two lines and what is between them.

**Git hooks.** `lefthook install` writes hooks into `.git/hooks`. To remove them, run `npx lefthook uninstall`. Where bd owns `core.hooksPath`, the installer leaves bd's shims as they are. It adds its own hook files beside them as `<hook>.old`, and as the hook itself where bd has none. Each of these files holds the line `# repo-gates:lefthook-chain`. Delete the files that hold it.

**Edits to files you own.** The installer edits these five files, and only to add the entry it owns. The rule for these edits is stated once, in the section on host files below. To remove an edit, delete the entry.

| file | entry | to remove it |
|---|---|---|
| `package.json` | `scripts.gates` = `bash scripts/gates.sh` | delete the line |
| `.claude/settings.json` | two `hooks.PreToolUse` entries: the verify-owed hook and the lane-first guard | delete those entries |
| the oxlint config | `ignorePatterns` entries for the files it installed | delete the entries |
| `biome.json` | `files.includes` entries: `**`, `!tools/oxlint/anti-slop` and one `!` for each path bd owns | delete the entries |
| `tsconfig.json` | `exclude` gets `tools/oxlint/anti-slop`, and `compilerOptions.types` gets `"node"` | delete the entries |

The installer never edits `pnpm-workspace.yaml`. It prints the entry you add by hand. The `/setup-gates` skill writes more files than the installer does, such as `docs/reviews/.gitkeep`. Its steps list them.

## Known issues

These are the open problems that a user can meet.

- The `test-clones` and `type-laundering` gates cannot record that a seeded allowlist has fallen to zero. You must edit the allowlist by hand.
- The ai layer prints where the Claude Code memory seed goes. It always names a path under `~/.claude`. It ignores `CLAUDE_CONFIG_DIR`.
- On some hosts Vite prints a warning about its native config loader for `tests/drift-referents.vitest.config.ts`.
- The `mirrors`, `test-clones` and `type-laundering` gates use the TypeScript JavaScript compiler API. TypeScript 7 does not have it. On a TypeScript 7 host the installer leaves these three out.
- A re-run without `--force` keeps an older copy of an installed script. It does not tell you that the copy is out of date.
- The `e2e-discovery` gate looks for specs in `tests/e2e/*.spec.ts`. If your specs live elsewhere, set `E2E_SPEC_GLOB`.
- On npm hosts the gates call tools with `npx <tool>`. In one run, `npx` resolved a different package than the host declares, three times. It did not repeat in later calls, and the cause is unknown.
- Some wording in the skill's tailor step is false or incomplete. For example, some code snippets in it fail the type-check with error TS2835 (an import without a file extension). Read each snippet before you paste it.
- Some in-place edits of host files do not keep the indentation of the file. Read the diff after the install.
- The `gates.yml` workflow does not fail with a clear message for a pull request with an empty head sha. It also uses `actions/checkout` at the tag `v4`, not pinned to a commit.
- The proof recipes in step 6 of the skill have two small gaps. One is unclear wording about the reset step. The other is a plant file that is an unused import. The unsafe fixers of oxlint and biome empty it. The installer's hooks use only safe fixes.

## The one rule for host files

repo-gates edits a file the host owns only to add an entry it owns (a hook, the `gates` script, an ignore entry for a file it installs), as a textual insertion that keeps every other byte, and only where the edited file reads back with the entry in it: strict JSON, no `extends`, and a layout the insertion can follow. Anywhere else it writes nothing and prints a note with the exact entry to add by hand, and a file or an entry the host already owns (a different `gates` script, a `biome.jsonc`, an `oxlint.config.ts`) is always a note, `--force` included. Every run prints one line per file under `host files:`, in one of three shapes: `<file>: added <entry>` (`WOULD add` under `--dry-run`), `<file>: NOT edited (<reason>). Add: <entry>`, or `<file>: present (<what>)` when the entry is already there and nothing is written. The five files are `package.json` (`scripts.gates`), `.claude/settings.json` (`hooks.PreToolUse`), the oxlint config (`ignorePatterns`), `biome.json` (`files.includes`) and `tsconfig.json` (`exclude`, and `compilerOptions.types`). The test suite runs the real Biome 2.5.12, oxlint 1.82.0 and tsc 5.9.3 and 6.0.3 on each added entry; Claude Code cannot run there, so its reading of `.claude/settings.json` is held by a byte compare and a re-parse.

## What it installs, and why each piece exists

Every gate here was written after a specific failure. The failure is in the
header comment of the file that fixes it.

**`scripts/gates.sh` + `scripts/check-gates.sh`** — the gate set runs as a
*command*; the `pre-push` hook is a millisecond check that it passed on this
exact commit. Git resolves the remote refs *before* invoking `pre-push`, so a
long hook leaves that connection idle and the push dies of SIGPIPE (exit 141)
having transferred nothing — every command green, git printing no message,
because a signalled process has none. A stub hook of `sleep 120; exit 0`
reproduces it; `sleep 40` does not. The stamp refuses a dirty tree, and refuses
when it does not name `HEAD`. It fails **closed**.

**`.github/workflows/gates.yml`** — CI runs `bash scripts/gates.sh --ci`: the
same list, in the same file, so a gate added to `scripts/gates.sh` runs in CI
the moment it lands. `--ci` writes no stamp and skips only the gates named in
`CI_SKIP_NAMES`, each with a reason in `CI_SKIP_WHY`, each printed as a visible
`skip (ci)` row. A skip naming something that is not a gate, or a skip with no
reason, stops the run as BROKEN. The list ships empty. The workflow installs
with the detected package manager (the lockfile-enforcing form when a lockfile
exists) and triggers on the branch the repo has. It is written by default; an
existing file of that name is kept unless `--force`.

On a pnpm host with lefthook as a dependency, that frozen install exits 1 on pnpm 11 and
12 (`ERR_PNPM_IGNORED_BUILDS`, measured on 11.29.0 and 12.12.0; pnpm 10.34.9 only warns),
because lefthook's postinstall is an unapproved build script. The installer prints a note
with the one change that clears it, `allowBuilds:` / `lefthook: false` in
`pnpm-workspace.yaml`, and writes nothing itself. The workflow needs no other change.

**`scripts/check-ci-skips.mjs`** (the `ci-skips` gate, always in the set) +
`scripts/lib/gate-names.mjs` — three rules over the gate set itself. A gate
whose script imports `@playwright` must be a named CI skip: it passes on every
developer machine and fails on every CI run, so nothing local can catch it.
Every `check:*` / `lint:*` / `verify:*` / `verify-*` package.json script (except one whose
name ends in `:fix` or `:write`, which the gate lists as not counted), and every
`scripts/check-*` and `scripts/verify-*` file, must be run by a gate row or be named in the
script's exemption lists with a reason (`NOT_A_VERIFIER` for a script, `NOT_A_GATE_SCRIPT` for
a file: naming one does not exempt the other). A bare `verify`, `lint` or `check` script, and
a name with no separator after `verify`, are not counted. A check nothing runs can sit red for weeks
while every gate run is honest and green. **In an existing repo this gate can be red on the first
run** (an ungated `lint:css` script is enough); the installer runs it once and prints
what it found.

A gate may end its output with a `BYPASS: <why>` or `SKIP: <why>` line and exit
0. The runner prints that row as `BYPASS` or `skip` instead of `ok`, records it
in the stamp, and `scripts/check-gates.sh` repeats it at push time.
`scripts/lib/git-env.sh` clears a leaked `GIT_DIR` before either script asks
git where the stamp lives.

**`lefthook.yml`** — `pre-commit` fixers run sequentially, never parallel: two
passes that both rewrite the same staged files will have whichever writes last
silently discard the other's fixes. `pre-merge-commit` exists because git runs
that hook — not `pre-commit` — for a clean merge made by `git merge`. Without it, a
real three-way merge is linted by nothing: two branches can each add one
far-apart, individually-clean change that together is broken, git auto-merges
them with no conflict, and it lands unchecked. The `lint` job runs Biome, else
ESLint, else oxlint (without the anti-slop setup); an oxlint beside Biome or ESLint gets
its own `oxlint` job, and a Prettier or oxfmt host gets a `format` job (Biome's check
already covers the format). A merge job never writes. If no linter is detected, no lint
job is written and you are told so, rather than handed a hook that runs `true`;
with the board layer the hook also runs `review-undone` (below).

**Prettier, oxfmt and plain oxlint** are detected the way Biome and ESLint are, by what
the host has, and never asked about. Each gets a gate row and, where the tool can write, a
`pre-commit` fixer on the staged files (`stage_fixed`, sequential, lint fixers first and the
formatter last):

| detected by | gate row | pre-commit fixer | merge job |
|---|---|---|---|
| a `prettier` dependency, a `prettier` key in `package.json` or `package.yaml`, or a config Prettier 3 reads (`.prettierrc`, `.prettierrc.{json,yaml,yml,json5,js,cjs,mjs,ts,cts,mts,toml}`, `prettier.config.{js,cjs,mjs,ts,cts,mts}`) | `prettier-check`: `prettier --check .` | `prettier --write --ignore-unknown` | `format` |
| an `oxfmt` dependency, or `.oxfmtrc.json`, `.oxfmtrc.jsonc`, `oxfmt.config.ts`, `oxfmt.config.mts` | `oxfmt-check`: `oxfmt --check .` | `oxfmt --write --no-error-on-unmatched-pattern` | `format` |
| an `oxlint` dependency or an `.oxlintrc.json`, with no anti-slop setup | `oxlint-check`: `oxlint --deny-warnings` | `oxlint --fix --no-error-on-unmatched-pattern` (safe fixes only) | `lint` (or `oxlint` beside Biome or ESLint) |

`--deny-warnings` because every rule oxlint runs by default is a warning (measured on
1.82.0 and 1.96.0): bare `oxlint` prints a `debugger` statement and exits 0, a gate that
cannot go red. With the anti-slop setup `slop-check` already runs oxlint, so there is no
second oxlint row. Like the Biome one, the Prettier and oxfmt installs print a one-time
format command for the files init wrote (both tools read `.prettierignore`, so the lines
that keep them off bd's files go there; repo-gates writes no ignore file).

**Two formatters over the same files** undo each other (measured: after `biome check
--write`, `prettier --check` and `oxfmt --check` both exit 1, and the other way round), so
one is wired by a fixed order, Biome, then oxfmt, then Prettier. The others get no gate
row and no fixer, and the install prints a `formatters:` note naming them. A Biome whose
`biome.json(c)` turns its formatter off (`"formatter": { "enabled": false }`) is a linter
beside the real formatter, and both are wired; a config that cannot be read counts as a
formatting Biome.

**Who owns the hooks** — `init` reads `core.hooksPath` before it writes
anything, and `--dry-run` prints what it found. Unset (git's own dir): `lefthook
install`, unless that dir already holds a hook that is not lefthook's at a name
lefthook.yml declares (`lefthook install` would rename it to `<hook>.old`, where
git never runs it): then `init` refuses, naming the file; a hook at any other
name is left alone and noted. bd's `.beads/hooks`, or bd's shims in git's own dir
(`bd hooks install` with no flag, core.hooksPath unset): bd's shims are kept byte-for-byte and
lefthook runs behind them, as `<hook>.old` (bd runs that file as its chained
hook and returns its exit status) or as the hook itself where bd has none;
without `bd` on PATH bd's shims run nothing, so a push with no gate stamp goes
through there: repo-gates' own hooks and `scripts/gates.sh` warn on stderr and suggest
installing bd, they do not block; CI remains the backstop, and so does the hook-receipts gate on an install that has it. In `.git/hooks` this is not tracked
or shared: each clone needs `bd hooks install` and `init` run in it. A path where every hook is
lefthook's: `lefthook install --force`. Anything else (husky, a custom dir, an
unrecognised bd layout, a bd shim with a line other than `#!`, blank or comment outside its BEGIN..END section, bd's dir seen from a linked worktree, which `init` leaves
to the main checkout): refused by name, non-zero, nothing written. Re-run with
`--no-lefthook` to install the rest and wire the hooks yourself.

**Hook receipts** (repos where lefthook is a dependency) — a `commit-msg` job
(`scripts/hook-receipt.sh`) writes a `Hook-Receipt:` trailer into every commit
whose commit-stage hooks ran, and the `hook-receipts` gate
(`scripts/check-hook-receipts.mjs`) refuses a branch carrying a commit without
one: `--no-verify`, `core.hooksPath`, a server-side merge. Commits up to and
including the one that lands the install are not owed a receipt. By default the
gate derives that cutoff (the oldest commit that added the hook script) and says
so on every run; pin it by running `init` with `HOOK_RECEIPTS_CUTOFF=<sha>`, or
by editing the constant. `scripts/hook-receipt-exceptions.json` ships empty; an
entry is honoured only for a commit already on the published ref
(`PUBLISHED_REF=<ref>` at `init`, default `origin`'s HEAD branch). Not installed
when lefthook is not a dependency, with `--no-lefthook`, or when `lefthook.yml`
already has its own `commit-msg` block — and the install says which.

**`scripts/e2e-integrity.sh`** (lanes-e2e layer, `--with-lanes` with Playwright) — compares the *set* of spec
files on disk against the set Playwright actually lists. Not `count > 0`. One
stray non-Playwright test in the spec directory killed discovery for a whole
suite while every targeted run kept passing: the gate was dead and nothing said
so.

**The e2e freshness set** (lanes-e2e layer, `--with-lanes` with Playwright) — `scripts/e2e-full.sh` runs the
whole suite under the e2e lease and is the only writer of a per-worktree e2e
stamp; the `e2e-freshness` gate (`scripts/check-e2e-freshness.mjs`) refuses a
tree that something the browser can reach (`WATCHED` in
`scripts/lib/browser-reach.mjs`, derived at install from the paths that exist)
has changed since the stamp, and holds a failure-count ratchet in
`scripts/e2e-baseline.json`. It checks the claim, never runs a browser, and is a
named CI skip. The baseline ships unseeded, so the row reads `skip` until a first
sweep is recorded (`bash scripts/e2e-full.sh`, then
`node scripts/check-e2e-freshness.mjs --write --raise-baseline`). Which app and
port a sweep measured lives in `scripts/app-identity.mjs`: state the port with
`E2E_DEFAULT_PORT=<port>` at `init`. `scripts/e2e-lease.sh` comes with it, and
`tests/e2e/lease-check.ts` holds the lease check your Playwright `globalSetup`
should call first; the install prints the line, because repo-gates does not
edit a runner config.

**`tools/oxlint/anti-slop/` + `.oxlintrc.json` + the `slop-check` gate** (repos
where `oxlint` and `@oxlint/plugins` are both dependencies) — a vendored oxlint
plugin of type-honesty rules. A stub that ends `as unknown as RealType` tells the
compiler to stop checking, so a test double falls behind the type it stands in
for and nothing says so until after a merge; `anti-slop/no-chained-type-assertions`
makes that an error. An oxlint config that already exists keeps its rules and plugins. If
it does not load the plugin, the keys to merge are printed and the gate is
withheld until it does, because `slop-check` without the plugin would be a green
tick for nothing. Whether or not it loads the plugin, that config lints the
files init installs with its own rules, which they were not written for, and the
`slop` job and `slop-check` run oxlint over the whole tree; the `ignorePatterns` entries
(installer paths only, never a glob over `scripts/` or `tests/`) that keep them out are
added to a strict-JSON `.oxlintrc.json` and printed as a note for any other config (the rule above).
With those entries a host whose own config produced 769 errors in the installed files had none
left (measured on oxlint 1.94.0). A config init wrote itself is not touched, and one that already
lists every entry as an exact string in `ignorePatterns` with no `!` element after it is `present`.
A glob is not judged. A file you edited or reformatted since the install is not listed: add its path yourself.
Oxlint reads configs below the root too (measured on 1.82.0: `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.*` in a directory), and the closest one governs a file, so the root's entries do not keep the installed files in that directory out of the lint; each such config (a nested `.oxlintrc.json`, say) is one more host file under the rule above: it gets the entries of the installed files it governs, relative to its own directory (where oxlint reads a nested `ignorePatterns` from), and its own `host files:` line with its path. A nested config in a directory that holds no installed file is never read or written.
The plugin's files import each other with `.ts` extensions, so
`tsc` rejects them (TS5097); when the repo has a `tsconfig.json`, init adds the
plugin directory to its `exclude` (the rule above; with no `exclude` the new one also carries
the defaults an explicit `exclude` replaces, and `outDir`). A tsconfig with comments, trailing commas
or `extends` gets the note. `biome.json` gets `files.includes` entries
`!tools/oxlint/anti-slop` and one `!` per bd-written path (`.beads`, `AGENTS.md`, ...), behind its
positive first pattern (measured: before it they match nothing). With `oxlint` but no `@oxlint/plugins`,
nothing is installed and the package to add is named. Needs Node ≥22.18 (or
Bun) to load the plugin's `.ts` entry; see `tools/oxlint/README.md` once
installed.

**Node types** — the installed `tests/**/*.ts` helpers import `node:fs`, `node:os` and `node:path`, so the
`type-check` gate needs node types. The installer installs no package, and the package alone is not the
whole answer. TypeScript 6 changed the default of `compilerOptions.types` to `[]`, so it loads no `@types`
package by itself ([release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html)):
measured with a real tsc, `@types/node` installed and not listed gives TS2591 on 6.0.3 and none on 5.9.3. A `types`
list without `node` unloads it on any TypeScript, and a `types` set only in an `extends` base counts (a `types` of
its own replaces the inherited list; it is not merged). The plan therefore asks "does this TypeScript load the
package?" (`detected.nodeTypesLoaded`, from `nodeTypesLoad` in `lib/plan.js`: the installed major, else the
largest the declared range allows; `types` read as text, through `extends` to a relative path or a package's
`tsconfig*.json`). When the package is there and not loaded, `tsconfig.json` gets a host-files row,
`compilerOptions.types` += `"node"`: an edit for strict JSON with no `extends`, a `NOT edited` note for any other file
(a note for an inherited list gives the whole list, with `"node"` in it). A config that cannot be read, an `extends`
that cannot be followed, say, gets a note that says so; nothing is guessed. Where the package is absent the
`node-types` missing-package row stays, and the same tsconfig row follows its install. `bun-types`, `@types/bun`
and `"types": ["bun"]` load node's types the same way (measured on 6.0.3), and so does `"types": ["*"]` on 6 and later.

**`scripts/check-temp-dirs.mjs`** (vitest or Playwright repos) — a test may not
call `mkdtemp`/`tmpdir` itself; it gets its directory from a helper that
removes it. A ban, not "does the file clean up": cleanup in a branch that never
runs passes that check and still fills `$TMPDIR` until timing-sensitive suites
fail for a reason that reads as a regression. Installed with one helper per
detected runner — `tests/helpers/temp-dir.ts` (vitest) and
`tests/e2e/temp-dir.ts` (Playwright). It is on by default, so in an existing
repo whose tests call `mkdtemp`/`tmpdir` it is **red on the first run**: each
hit is a real leak site, fixed by switching that test to the helper. In a new
project with no test file yet it exits 0, says it is holding nothing, and its
row in the gate run reads `skip`, not `ok`.

**`scripts/check-baseline-commits.mjs`** (installed with `--with-drift`, or when
`scripts/*.json` already holds a ratchet baseline) — the commit recorded beside
a baseline's numbers must be reachable from HEAD. A squash merge dissolves the
commit a branch stamped, leaving numbers attributed to a tree nobody can check
out. An unseeded baseline (`null`, nothing beside it) is green and listed as
such.

**The board layer** (`--with-board`, which needs `bd` on the PATH and a
`.beads` directory; repo-gates never runs `bd init`) — open work is `bd` issues
labelled `board`, four cells in `board.*` metadata, judged through a tracked
snapshot, `docs/board.jsonl`. Two gates: `board-sync` (`scripts/board-sync.mjs`)
compares the snapshot with `bd`, strict on the main branch, a `BYPASS` row on a
lane, and skipped in CI by name with its reason (no `bd` on a runner);
`parked-items` (`scripts/check-parked-items.mjs`) ratchets the board's size and its
rows without a condition, refuses a row with no condition, and fails when a
condition comes TRUE — the grammar is `docs/PARKED.md`. The snapshot and
`scripts/board-baseline.json` ship empty; `parked-items` reads `skip` only while
the board has no row, no suppression file is scanned and no parked marker but its
canary exists, and reads `ok` on a host whose lint configs or allowlists the
installer listed (it measured those and the canary). Two more gates read reports, not `bd`:
`review-undone` (`scripts/check-review-undone.mjs`, also the `pre-merge-commit`
job) refuses an item under a `## Left undone` / `## Deferred` / `## Owed` heading
in `docs/reviews/` or `docs/lanes/` that does not end in `-> board: "<phrase>"`,
`-> fixed: <sha | path "anchor">` or `-> dismissed: <reason>`, per-file ratchet
`scripts/review-undone-baseline.json` shipped empty; `lane-pending`
(`scripts/check-lane-pending.mjs`) refuses `PENDING`, `TBD` or `TODO(measure)`
outside a code fence in `docs/lanes/`. With no report there, each reads `skip`.
Without the prerequisite `--with-board` exits 1, writes
nothing and says which half is missing.

**The ai layer** (`--with-ai`; `--no-ai` is still accepted and changes nothing: the layer is off by default, and one already on disk is neither removed nor refreshed on that run). The process section
in `CLAUDE.md` / `AGENTS.md`: tracer-vs-arc tiers, the delivery loop, values as
acceptance criteria, merge-locally, and the open-work and parallel-lanes parts
only when the board layer and the lanes layer are installed. Marker-delimited, so
a re-run updates it instead of stacking a second drifting copy. PreToolUse hooks
merged into `.claude/settings.json` (the rule above; a file that is not strict JSON is a
note that also stops the install, because the hook scripts are installed to be registered):
the VERIFY-OWED hook, and with the lanes layer `scripts/hooks/lane-first-guard.mjs`,
which refuses an agent's edit to `src/` or `scripts/` in the main checkout. Four
project skills in `.claude/skills/`. A memory seed is NOT written: Claude Code
keeps project memory outside the repository, so the install prints where it goes.

**`--with-drift`'s four gates in `scripts/gates.sh`** — `mirrors`, `test-clones`,
`type-laundering`, `breakpoints` — hold the same kind of fact `tests/drift-referents.test.ts`
holds, at a different grain: a *description* of agreement between two copies
(`mirrors`), structurally-identical test doubles that can silently redefine a
contract (`test-clones`), a cast that switches off the only thing keeping a
double in step with what it doubles (`type-laundering`), and a viewport number
with no symbol for any of the above to see (`breakpoints`). The first three
call the JS compiler API of `typescript` and are installed only when that
package is a dependency AND exposes it (a `tsconfig.json` alone is not enough,
and TypeScript 7, the native compiler, has no such API: installed major below 7,
or with nothing installed a declared range whose every version is below 7; see
`scripts/lib/repo-root.mjs` and `scripts/lib/ts-decls.mjs`). They read `.ts`, `.tsx`,
`.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` and the `<script>` block of `.svelte`
(`type-laundering` only the four TypeScript extensions, since a `.js` test file has no type
assertions), so a React host's components and `.test.tsx` files are read; the list
lives once, in `ts-decls.mjs`. `.tsx` is parsed as TSX, `.ts`, `.mts`, `.cts` and the `.svelte` script block as TypeScript, and
`.js`, `.jsx`, `.mjs` and `.cjs` as JSX, so a `.js` file holding JSX is read; a `.js`, `.mjs` or `.cjs` file
holding TypeScript angle-bracket syntax, the cast `<T>x` or a generic arrow with a bare type parameter, `<T>(x) => x`, is not valid
JavaScript and now stops the run as BROKEN, where it parsed before.
`breakpoints` is CSS/JS-text-only and needs neither. `test-clones`, `type-laundering` and `breakpoints` keep a ratchet
baseline that repo-gates ships **empty**, because it does not know this repo's
history, so on an unseeded tree each reports its counts as informational
while it finds none, and `test-clones`, `type-laundering` and `breakpoints` exit 1 on the
first finding they count; seed with `--write --raise-baseline` on a clean,
committed tree (see each script's own header). `mirrors` holds whatever
`/** @mirrors <path>#<symbol> */` annotations already exist, and needs none to
start.

## Options

| flag | what it adds |
|---|---|
| `--with-board` | the board layer (see "The board layer" above); exits 1, writing nothing, without `bd` on the PATH and a `.beads` directory |
| `--with-ai` | the ai layer (see "The ai layer" above): process section, PreToolUse hooks (the VERIFY-OWED hook comes with it), four project skills |
| `--with-lanes` | the whole lanes-e2e layer: `scripts/lane.sh` (worktree + own `node_modules` + reserved port; bases on the invoking HEAD, `rm` stops whatever listens on the lane's port, and `prune` removes lanes merged into `LANE_MAIN`) · `scripts/git-guard.sh` (refuses git discard forms in a lane shell) · `scripts/e2e-lease.sh` (single-holder `mkdir` lease) · `LANES.md`: with the board layer, a pointer to the bd board's rules in `docs/PARKED.md`; without it, an in-file board with a *Needs a human* table. With Playwright detected it also installs the e2e parts (`e2e-integrity.sh`, `e2e-full.sh`, the freshness gate, red arms, `tests/e2e/lease-check.ts`). The red-arms gate counts the specs your Playwright config names (`testDir` and `testMatch`, read as text, never run; `tests/e2e/*.spec.ts` when it names neither), through `scripts/lib/spec-set.mjs`, the same derivation the freshness reach rows use; a config it cannot read as literals fails the gate closed, and `RED_ARMS_SPECS=<globs>` names the set by hand; without Playwright those are left out and a line says so. |
| `--with-drift` | `tests/drift-referents.test.ts` — every path and backticked `CamelCase` symbol named in a comment must resolve; self-cleaning allowlists; catches "never existed" claims git disagrees with. Plus four gates in `scripts/gates.sh`: `mirrors` (an `@mirrors` annotation's body must still equal its target's), `test-clones` (ratchet on identical test doubles), `type-laundering` (ratchet on `as unknown as <project-local type>` in tests), `breakpoints` (ratchet on how many places a CSS media feature is written) — see "What it installs" above |
| `--with-verify-owed` | a Claude Code `PreToolUse` hook that blocks `git merge`/`git push` while any doc carries an active VERIFY-OWED marker (the word with two asterisks before it) (`--with-ai` installs it too; the flag installs this one hook alone) |
| `--all` | every layer whose prerequisite is present, plus drift and verify-owed; one line for each layer left out and why (only board has a prerequisite) |
| `--no-ai` | accepted so old commands run; changes nothing (ai is off by default), removes nothing, and leaves the ai files of a host that has them as they are on that run. With `--all` it keeps ai out of the set. |
| `--doc <path>` | which doc gets the process section |
| `--no-lefthook` | leave `lefthook.yml` alone |
| `--dry-run` `--force` | plan only · overwrite existing files (never a host file the rule above says to note) |
| `--plan-json` | the plan as one JSON object on stdout, nothing written (see "`--plan-json`" below) |

The guard runs in the pre-commit job through its own vitest config, so a host `include` that leaves
out `tests/` does not hide it. The host's `test` gate runs it only if that include reaches `tests/`;
the install prints a note saying so, and the gate row to add if you want the guard checked on a
`--no-verify` commit too.

`tests/drift-referents.test.ts` **will fail on first run** in an existing repo.
That is the point: it is reporting real dead references. Fix them, or allowlist
with a reason — all three of its allowlists are self-cleaning, so an entry that
stops matching fails and tells you to delete the line.

The four ratchet/mirror gates behave differently on an unseeded install: they
ship with no history of this repo's own counts. When a gate finds nothing to
count, it exits 0 with "nothing to hold yet" (`mirrors`: "nothing to check yet") and the gate run shows a `skip` row,
not `ok`. When `test-clones`, `type-laundering` or `breakpoints` finds something,
it exits 1 against the empty baseline (`NEW CLONE FAMILY`, `NEW LAUNDERING`,
`NEW BREAKPOINT`) until you seed one. `mirrors` has no baseline: it exits 1 on any
`@mirrors` annotation that is attached to no declaration or no longer matches its
target. Seeding is described in "What it installs" above.

The never-claim check is deliberately narrow: intransitive `existed` and the
passive voice only. "X never built Y" is a sentence about X doing something, not
about X existing, and reading it as the latter fails a gate over correct prose.

## `--plan-json`

`repo-gates init --plan-json` takes the flags of `init` and runs the whole install as a dry run, but prints
the plan as ONE JSON object (and nothing else on stdout) instead of the report, so a script, such as the
`/setup-gates` skill, reads the facts instead of parsing prose. It writes nothing and carries the same
values `--dry-run` prints: the same gate rows, host-file lines and layer lines (the test suite runs
both on each host shape and compares). The installer still never asks and never picks a layer for you; the
object only says what is there and what each flag would do.

| key | holds |
|---|---|
| `schema` | `2` (was `1` before the plan carried the host's choices); a change to a key's meaning or a removed key raises it |
| `source` | what the `source:` line states: `version`, `sha`, `uncommitted` (a count, or `null`), `reason` (why a sha or a count is missing, or `null`), `line` |
| `root`, `packageManager` | the repository, and `name`, `lockfile` (`null` when npm is only the fallback), `exec` (`npx`, `bunx`, `pnpm exec`, `yarn`), `run`, and the facts the setup skill's stack check needs: `lockfiles` (every lockfile found), `managers` (the managers they belong to), `declared` (the `packageManager` field of `package.json`, or `null`), `yarnPnp` (a yarn Plug-n-Play host: a `.pnp` file and no `node_modules`) |
| `stack` | the installer's verdict on the stack, so the skill combines no fact itself: `verdict` (`supported`; `refused`, nothing is installed; `stop`, the one reason is that there is no lockfile yet) and `reasons`, one text each (more than one lockfile family, typescript not a dependency, no `tsconfig.json`, a yarn Plug-n-Play host, no lockfile) |
| `detected` | one boolean per tool the report's `detected` line names (`biome`, `eslint`, `prettier`, `oxfmt`, `typescript`, `vitest`, `playwright`, `oxlint`, `lefthook`), and `bd`, `beads`, `effect`, `typescriptPackage`, `tsconfig` (a `tsconfig.json` is there), `nodeTypes` (a package name or `null`), `nodeTypesLoaded` (the package is there and this TypeScript loads it: false on TypeScript 6 without `node` in `types`), `typescriptCompilerApi` |
| `layers` | `lanes`, `board`, `ai`, `drift`, each: `flag`, `on` (as this run resolved it), `removable` (`false` for a `lanes`, `board` or `ai` that is on disk: the installer never removes a layer, so it cannot be left out), `onDisk` (`found`, `marker` file), `prerequisites` (`met`, `reason`), `partsLeftOut` (for a `lanes` kept from disk without Playwright: the Playwright parts, the same list as the `lanes` row of `missingPackages`, then the lane tooling when `scripts/lane.sh` is not on disk; for `ai`: the lane-first-guard hook, when the lane parts are not installed); `lanes`, `board` and `ai` carry the report's `line` too |
| `hooks` | `owner` (`default`, `lefthook`, `bd`, `other`), `action`, `layout`, `summary` (the report's `hooks` line), and `receipts`: `on`, `reason` when off (`no-lefthook-flag`, `lefthook-not-dependency`, `commit-msg-block`), `cutoff` (`null`: the gate derives it from the install commit), `publishedRef` |
| `inferred` | the plan the repository itself asks for, from `lib/infer.js` (one function, so the skill holds no copy of the rules): each of `lanes`, `board`, `ai`, `drift` with `on` and `evidence` (the file or fact that decided it); `packages`, each missing package with `id`, `part`, `answer` (`skip` unless `.repo-gates.json` says otherwise: inferred mode never installs a package) and `evidence`; `flags`, the exact flag list of that plan, which `--dry-run` turns into the layers `layers` names. The rules: `lanes` on when Playwright is detected (its config file or the `@playwright/test` dependency), `board` on when `.beads/` exists and `bd` is on the PATH, `ai` on when `CLAUDE.md` or `.claude/` exists, `drift` on when vitest is detected (its config file or dependency). A layer already on disk is on, with its marker file as the evidence (a re-run keeps it, so an `off` answer for `lanes`, `board` or `ai` that is on disk is not honoured, and the evidence says so). A kept `board` whose `bd` is missing stays on without its flag, which would be a refusal. A `.repo-gates.json` answer of `on` for `board` where `bd` or `.beads/` is missing is not inferred on, for the same reason, and the evidence says so; the same answer for `lanes` without Playwright or `drift` without vitest stands, a partial install the installer states |
| `hostChoices` | `null` when the host has no `.repo-gates.json`; else `file`, `layers`, `packages`, and `unused` (answers about packages the host no longer lacks, kept so the file can stay as it is). The file is the owner's, committed to the host: `{ "layers": { "lanes": "on", "ai": "off" }, "packages": { "@playwright/test": "install" } }`, a layer `on` or `off`, a missing package (by its `id`) `install`, `skip` or `self`. It answers over a rule, and the evidence of the layer names the file. A file that is not JSON (`host-choices-unreadable`) or holds an unknown key or value (`host-choices-invalid`) is a refusal. Only `--plan-json` reads it: a plain `init` never does, and the installer never writes it |
| `missingPackages` | each part that a package the host lacks leaves out or leaves inert: `id` (the package names, as `.repo-gates.json` answers by), `part` (`hooks`, `slop-gate`, `drift`, `node-types`, `lanes`), `packages`, `command` (the exact install command for the host's package manager); on pnpm, `hooks` has `before`, the `pnpm-workspace.yaml` entry that has to come first. The `hooks` row also has `leaves` (the local git hooks, the hook receipts) and `line`, the one sentence that says the hooks are installed inactive until lefthook is installed. The `vitest` row of the drift layer has `leaves` too: what vitest brings with it, `scripts/check-temp-dirs.mjs`, the `temp-dirs` gate and `tests/helpers/temp-dir.ts` (the temp-dirs ones only where no Playwright brought the gate already), so a fresh dry run after the install differs by exactly those. Without Playwright, a `lanes` row names `@playwright/test`, `leaves` (the parts the lanes layer's own line leaves out), `then` (`command` to download the browsers, and the note that it is a few hundred MB) and `needs` (the host still needs a Playwright config and specs before the red-arms gate leaves skip) |
| `hostFiles` | one row per edit or note under `host files:` (on pnpm with lefthook already a dependency and its build blocked, a note row for `pnpm-workspace.yaml` and its `allowBuilds` entry): `file`, `status` (`edit`, `note`, `present`), `entry` or `what`, `reason` for a note, and the report's `line` |
| `gates` | the rows of the gate set, `name` and `cmd`, cheapest first |
| `notes` | the report's `notes:` list, as strings |

A refusal (`--with-board` without `bd` and a `.beads` directory, `--with-ai` with `--no-ai`, a host with no
`package.json`, an unmergeable `.claude/settings.json`, ...) prints `{ "schema": 2, "refusal": { "code", "message" } }`
and exits 1, with nothing on stderr (git's own `fatal:` line included) and nothing written. A crash prints no object, so a script tells the two apart
by whether stdout parses to an object with a `refusal` key.

## Upgrading an existing `--with-drift` install

Reinstalling over files that already exist needs `--force`, and `--force`
overwrites `tests/drift-referents.test.ts`. Since the
2026-11-19 re-port:

- **Allowlists are renamed.** `PATH_ALLOWLIST` is now `ALLOWED_PATHS`, and
  `SYMBOL_ALLOWLIST` is now `ALLOWED_SYMBOLS`. `NEVER_CLAIM_ALLOWLIST` keeps its
  name. Copy your entries across before you overwrite, or you lose them.
- **Backticked names in markdown are no longer checked.** Paths in markdown
  still are. Names in code comments still are.
- **An absence marker reaches less.** In markdown, a "removed" or "no longer"
  covers its own sentence, table row or list item, not the whole line or
  paragraph. Citations it used to excuse can go red.
- **`mirrors`, `test-clones` and `type-laundering` now read `.tsx`, `.jsx`, `.mts`, `.cts` and `.cjs`,
  and parse `.js`, `.mjs` and `.cjs` as JSX.** On a host with such tests or sources, the `test-clones`
  and `type-laundering` counts can rise after upgrading, and the gate goes red. A `.js` file holding
  JSX stopped `mirrors` and `test-clones` as BROKEN before and is now read, so its declarations
  count for the first time. A `.js`, `.mjs` or `.cjs` file holding TypeScript angle-bracket syntax, the
  cast `<T>x` or a generic arrow with a bare type parameter, `<T>(x) => x`, is not valid JavaScript. It parsed before and is now BROKEN.
  Fix the new findings, or re-seed with `--write --raise-baseline` on a clean tree.
- **The pre-commit job now runs the guard through `tests/drift-referents.vitest.config.ts`.** The old
  job line, `vitest run tests/drift-referents.test.ts --silent`, printed `No test files found` and
  refused every commit on a host whose vitest `include` leaves out `tests/` (measured on vitest 3.2.7,
  4.1.12 and 5.1.2). A `lefthook.yml` written earlier keeps the old line, because a re-run never rewrites
  a `pre-commit` block that exists, and a re-run without `--force` still copies the new config file. Change
  the line in `lefthook.yml` to `<your exec> vitest run --config tests/drift-referents.vitest.config.ts --silent`
  (`npx`, `pnpm exec`, `yarn`, `bunx`); a re-run prints this line as a note when it finds the old one.

`scripts/gates.sh` flags: `--ci` (no stamp, apply the CI skip list) and
`--no-stamp` (run every gate, write nothing). Anything else is refused with the
usage line. The host's `test` gate runs in the background while the other gates
run in series, and its row is still printed at its own place; `--ci`,
`GATES_SERIAL=1`, and a plan with no `test` gate run every row in series.
`GATES_BG_NICE` (0 to 19) sets the background gate's niceness. The other rows
run in the foreground as they always did. The background gate is stopped on
every exit (TERM, then KILL after 5 s): a failed row, INT, TERM, QUIT, HUP, or
any other end but a KILL to the runner; the run then ends with 130 on INT, 143
on TERM, and by the same signal on HUP, and on QUIT where bash lets a script die of
it (macOS's bash 3.2 does; bash 5.3 on Ubuntu starts with QUIT ignored, so the run
ends with 131 instead). Ctrl-C at a terminal reaches the running row directly: the
row finishes its own cleanup, and the background gate is stopped as soon as the row
returns (rows run under `sh -c`; where `sh` is dash, as on Debian and Ubuntu, dash
dies of that Ctrl-C itself and the run ends by SIGINT even if the row handled it). A signal sent to the runner's
process alone is acted on when the current row returns. Two bash notices are known:
on Ctrl-\ while the background gate runs, bash 3.2 prints `Quit: 3` (bash 5, `Quit`)
for the row that died of it; and on macOS, rarely, bash prints `child setpgid (<pid> to <pid>):
Operation not permitted` when the gate launches, and the job still leads its own
process group.

## Requirements

A git repo with a `package.json`. Detects bun / pnpm / yarn / npm, biome,
eslint, prettier, oxfmt, oxlint, typescript, vitest, playwright, lefthook — and derives the gate set from
what it finds. The hooks are inert until lefthook is installed; the installer
says so and prints the one command.
On pnpm the note also carries the `pnpm-workspace.yaml` change that comes first (see the
CI workflow above), or the add exits 1 on pnpm 11.29.0 and 12.12.0.

## Running the tests

The installer needs Node 18 or later (`engines.node`). The test suite needs Node 22.18 or later, because some tests load a `.ts` configuration file and Node runs those without a flag only from 22.18. CI uses Node 22. A real run of `bin/repo-gates.js init --dry-run` on Node 20.20.2, the oldest Node measured, worked and wrote nothing. Node 18 itself was not run.

`npm install`, then `npm test`. Installs here run no scripts (`.npmrc` sets `ignore-scripts=true`), because lefthook's postinstall would write a hook into `core.hooksPath`, which a tool such as bd can own; the tests call the binaries directly. The full suite needs the devDependencies (lefthook, oxlint, typescript, vitest, biome, playwright, prettier, oxfmt): the tests that run a real hook, linter or drift guard find them in repo-gates' own `node_modules`, through `test/lib/borrow.js`. Without the install they skip with a reason naming what is missing and where it looked.

If a `.strip-terms` file is present at the repository root (or `REPO_GATES_STRIP_TERMS` names one), the strip test reads it: one private term per line, and no tracked file or path may name one. Git ignores the file, and the owner keeps one locally.

`npm test` never runs a test that needs a real `bd`, with or without bd installed, so it covers the same tests on every machine. Those tests run `bd init` in scratch repositories and drive the installed gates against it. Each one is skipped with the reason `needs a real bd: npm run test:all runs it`, and each test file that has any prints one line saying how many it left out. A pull request is expected to pass `npm test`.

`npm run test:all` runs every test, the bd ones included. It needs `bd` on the PATH (the suite was measured against bd 1.3.4; `brew install beads`, https://github.com/gastownhall/beads) and it fails, not skips, each bd test on a machine without it, so a full run cannot go green on a machine that could not run it. It sets `REPO_GATES_TEST_BD=1`, which is why it needs a POSIX shell; Windows is not a target of this repository. Every test that needs bd takes its skip from `test/lib/bd.js`, and `test/bd.test.js` fails if a test file decides it alone.


## The /setup-gates skill

`skill/setup-gates/SKILL.md` is a skill (Claude Code and pi read it) that drives this
installer on a TypeScript repository on bun, pnpm, yarn or npm, chosen by lockfile. It
need not be a web app. It refuses any other stack. See "What is supported" for the hosts it ran on. It reads `init --plan-json`, shows one table (the tools detected, each layer
inferred on or off with its evidence, each missing package) and asks one question: install the inferred plan, or
choose each option (each layer, and for each missing package `install`, `skip` or `self`). A host's committed
`.repo-gates.json` answers it ahead of time (see "`--plan-json`"); the skill writes that file only when the owner
asks. It runs seven steps and stops at the first one that
fails: preflight, an `init --dry-run` plan the owner approves once, the install on a
branch, tailoring, seeding the ratchets, proving each gate red then green in a throwaway
clone, and a hand-off with a per-gate receipt. It ships no script of its own. It
reads the inversion recipes from `payload/MANIFEST.json` when it runs.
`test/skill.test.js` checks every flag, environment variable and path it names
against `bin/`, `lib/` and `payload/`.

The skill needs a git clone of this repository, not the npm package. Its first step runs `git` on the
checkout to check that the payload is a committed one. The package ships `bin/`, `lib/` and `payload/` only.
Clone the repository, then link the skill rather than copy it, so both tools read the clone's copy and an
edit needs no re-copy (`REPO_GATES` is the path of your clone):

```sh
git clone https://github.com/wporoslo/repo-gates.git "$REPO_GATES"
mkdir -p ~/.agents/skills ~/.claude/skills
ln -sfn "$REPO_GATES/skill/setup-gates" ~/.agents/skills/setup-gates   # pi reads this
ln -sfn ~/.agents/skills/setup-gates ~/.claude/skills/setup-gates      # Claude Code reads this
```

## Origin

The gate set was first built inside a private project, and it is published here. The payload is its own source of truth, and `payload/MANIFEST.json` is its inventory. Every "measured" number in a comment was measured on a real tool, on the version it names.

## License

MIT. See `LICENSE`.
