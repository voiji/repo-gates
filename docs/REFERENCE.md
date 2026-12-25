# repo-gates reference

This is the long version: every file, flag, gate and edge case. The [README](../README.md) is the short one.

repo-gates adds a stamp-based pre-push gate, a merge-commit hook, and the process spine that goes with them to any JS/TS repository. It does this with one command.

A gate is a named command that must pass. A stamp is a record that the gate set passed on one commit. A host is a repository that you install repo-gates into.

## Quick start

Run the command from the root of a git repository that has a `package.json`:

```sh
npx repo-gates init           # or: bunx repo-gates init
```

The npm package holds the latest release. To run the latest commit instead, run it from the git repository. Pick one of these two ways.

Fetch it with npm:

```sh
npx --package=git+https://github.com/voiji/repo-gates.git repo-gates init
```

Or clone it and run the file:

```sh
git clone https://github.com/voiji/repo-gates.git ~/repo-gates
REPO_GATES=~/repo-gates
node "$REPO_GATES/bin/repo-gates.js" init
```

Start with `init --dry-run`. It prints the plan and writes nothing.

You can run `init` again safely. The installer does not overwrite a file that is already present unless you pass `--force`. It reports every skip. `--dry-run` prints the plan and writes nothing.

A re-run has one exception to that rule. If the plan now has a gate that an existing `scripts/gates.sh` lacks, the re-run adds that row. An example is a gate for oxlint after you add oxlint. The re-run never removes or changes a row. If a block in an existing `lefthook.yml` lacks a job of the repo-gates block, the re-run prints the job as exact YAML. It does not edit the file.

The installer keeps a record of what it installed in `scripts/repo-gates-files.json`. For each installed file, the record holds a hash of the payload template that the file came from. Data files (`.json` and `.jsonl`, such as seeded allowlists) are not in it. If a re-run finds a kept file whose payload changed after the install, it names that file. To take the new version, re-run with `--refresh <path>`, then read `git diff`.

A file that was installed before the record existed has no entry. The first re-run then compares the file with the payload and ignores formatting. It lists each file that differs once, and records it.

Every run, `--dry-run` included, prints one `source:` line near the top. The line names the commit of the repo-gates checkout that the installer copies the payload from. The checkout is the one that holds `payload/`, not the directory of the host. The installer reads the commit at run time. The line has one of these forms:

- `source: repo-gates <sha>` is the normal form.
- `source: repo-gates <sha> + <n> uncommitted changes in bin, lib, payload` means that changes in `bin`, `lib` or `payload` are not committed. The install still runs.
- `source: repo-gates <version> (no git checkout)` is the form for an npm package or a copy with no `.git`.
- `source: repo-gates <version> (no sha: <why>)` means that git cannot give a sha.
- `source: repo-gates <sha> (changes unknown: <why>)` means that git gives the sha but cannot list the changes.

A commit message or receipt that names the repo-gates commit takes the commit from this line.

### Core by default, and one flag for each other layer

A bare `init` installs core only. Core is the gate set, the stamp check, CI, lefthook, and the gates for the linter and the formatter that the repository already has. A layer is a group of files that the installer adds as one unit. Four more layers are opt-in, and a detection never turns one on:

| layer | flag | what detection does |
|---|---|---|
| lanes-e2e | `--with-lanes` | With Playwright detected, it adds the e2e parts. Without Playwright, `--with-lanes` still installs `lane.sh`, `git-guard.sh`, `e2e-lease.sh` and `LANES.md`. It prints which parts it left out. |
| board | `--with-board` | It needs `bd` on the PATH and a `.beads` directory. Without both, the flag exits 1 and writes nothing. |
| ai | `--with-ai` | none |
| docledger | `--with-docledger` | none. Detection never finds it, and `--all` does not add it. It needs the lane parts of `--with-lanes`. |

A lane is a git worktree with its own `node_modules` and a reserved port.

If no flag is given and a prerequisite is present, `init` installs core and prints one line. The line names the flag that adds the layer. The prerequisite is Playwright, or `bd` and `.beads`.

If a layer is already on disk, a re-run keeps it without its flag and prints `<layer>: kept, found <file>`. The file is the marker of the layer. The markers are `scripts/e2e-lease.sh` (lanes), `scripts/board-sync.mjs` (board) and `.claude/skills/earn-the-green/SKILL.md` (ai). The marker of docledger is a line in `LANES.md`, the heading of its section. A re-run never removes a layer. A kept layer keeps what is on disk and adds nothing that was not there. The one exception is docledger: a re-run appends its section to a `LANES.md` that lacks it. Take a host with the old defaults (Playwright, no `scripts/lane.sh`). A re-run without flags adds no `lane.sh`, `git-guard.sh`, `LANES.md` or lane-first-guard hook there. The printed line names these files and `--with-lanes`.

## What is supported

`init` reads your lockfile to choose a package manager: bun, pnpm, yarn or npm. The `/setup-gates` skill refuses a repository that is not TypeScript on one of these four.

- On bun, the skill ran end to end on a real host twice.
- On npm and pnpm, the skill ran once, end to end, on a real host for each: npm 11.19.1 and pnpm 12.12.0. Each run needed host edits that the skill did not name. Most of the causes were fixed afterwards, and no later run on a real host tested the fixes. Two causes are still open: wording defects in the tailor step of the skill (the fourth step), and `npx` resolving a different package on npm hosts. Treat a surprise there as a finding.
- On yarn, the skill never ran on a real host. Its yarn rows come from the table of the installer itself.
- The measurements for the package managers are hand measurements. The comments of the installer and the preflight notes of the skill record them. They are not test results. The lefthook postinstall script runs on npm 10 and 11, yarn 1.22.22 and bun 1.4.4. On pnpm 11.29.0 and 12.12.0, the script is a blocked build script, and the install exits 1. On pnpm 10.34.9, the install only prints a warning.
- The tests build hosts for each package manager as files and read what the installer prints. They do not run pnpm, yarn or bun.
- No repo-gates test ran the `gates.yml` workflow that the installer writes. A host finds out on its first push.
- The workflow `.github/workflows/test.yml` runs `npm run format:check` and `npm test` on Linux and macOS with Node 22. It passed on both systems on the main branch on 2026-12-05, before it ran the format check.
- The scripts need a POSIX shell. Windows is not a target.

## What the installer writes in your repository

`payload/MANIFEST.json` has one row for each file the installer can copy, with its layer. `init` prints each file it writes under `wrote:` and each edit under `host files:`. With `--dry-run`, it prints the same lists and writes nothing.

The installer never replaces a file you already have unless you pass `--force`. The skill commits the install on its own branch. To undo the whole install, revert that commit and run `npx lefthook uninstall`.

To remove one piece, delete its files with `git rm`. Then delete its row in `scripts/gates.sh` and its job in `lefthook.yml`. The `init` report names the gate rows.

### Files that every install writes

Every install writes `scripts/gates.sh`, `scripts/check-gates.sh`, `scripts/lib/git-env.sh`, `scripts/lib/gate-names.mjs`, `scripts/check-ci-skips.mjs` and `.github/workflows/gates.yml`. It also writes `lefthook.yml`, unless you pass `--no-lefthook`. If `lefthook.yml` exists, the installer adds only the top-level keys that it lacks. To undo that, delete those keys.

### Files that depend on what the installer finds

- With `oxlint` and `@oxlint/plugins`: `.oxlintrc.json` and the `tools/oxlint/` folder. The folder holds `tools/oxlint/README.md` and `anti-slop/`. It holds `anti-slop/effect/` only where `effect` is a dependency.
- With vitest or Playwright: `scripts/check-temp-dirs.mjs`, `scripts/lib/git-env.mjs`, `scripts/lib/repo-root.mjs`, `tests/helpers/temp-dir.ts` (vitest) and `tests/e2e/temp-dir.ts` (Playwright).
- With `lefthook` as a dependency: `scripts/hook-receipt.sh`, `scripts/check-hook-receipts.mjs`, `scripts/hook-receipt-exceptions.json`, `scripts/lib/hook-receipts-selfcheck.mjs` and `scripts/lib/git-reachable.mjs`.
- With a ratchet baseline on disk, or with a layer that brings one: `scripts/check-baseline-commits.mjs`.

A ratchet baseline is a file that records a count. A rise of the count fails the gate.

### Files that come with a flag

- `--with-drift`: `tests/drift-referents.test.ts`, `tests/drift-referents.vitest.config.ts`, `scripts/check-breakpoints.mjs`, `scripts/breakpoint-baseline.json`, `scripts/lib/ratchet.mjs`, `scripts/lib/repo-root.mjs` and `scripts/lib/git-env.mjs`. With `oxc-parser` 0.161.0, it also writes `scripts/check-mirrors.mjs`, `scripts/check-test-clones.mjs` and `scripts/check-type-laundering.mjs`. It then writes `scripts/test-clone-allowlist.json`, `scripts/type-laundering-allowlist.json` and `scripts/lib/ts-decls.mjs` too.
- `--with-lanes`: `scripts/lane.sh`, `scripts/git-guard.sh`, `scripts/e2e-lease.sh` and `LANES.md`. With Playwright, it also writes `scripts/e2e-integrity.sh`, `scripts/e2e-full.sh`, `scripts/e2e-environment.mjs`, `scripts/app-identity.mjs`, `scripts/app-identity.d.mts`, `scripts/e2e-baseline.json` and `scripts/check-e2e-freshness.mjs`. It writes `scripts/check-red-arms.mjs`, `scripts/record-red-arm.mjs`, `scripts/red-arm-record.mjs` and `scripts/red-arm-allowlist.json`. It writes `scripts/lib/browser-reach.mjs`, `scripts/lib/spec-set.mjs`, `scripts/lib/ratchet.mjs` and `scripts/lib/git-env.mjs`. It writes `docs/oracles/README.md` and `tests/e2e/lease-check.ts`.
- `--with-board`: `docs/board.jsonl`, `docs/PARKED.md`, `scripts/board-sync.mjs`, `scripts/board-baseline.json`, `scripts/check-parked-items.mjs`, `scripts/check-review-undone.mjs`, `scripts/review-undone-baseline.json` and `scripts/check-lane-pending.mjs`. It also writes `scripts/lib/board.mjs`, `scripts/lib/parked-evaluate.mjs`, `scripts/lib/parked-selfcheck.mjs`, `scripts/lib/md-fence.mjs`, `scripts/lib/ratchet.mjs`, `scripts/lib/git-env.mjs` and `scripts/lib/git-reachable.mjs`.
- `--with-ai`: `.claude/skills/delivery-loop/SKILL.md`, `.claude/skills/earn-the-green/SKILL.md`, `.claude/skills/park-with-a-condition/SKILL.md`, `.claude/skills/one-fact-one-place/SKILL.md`, `.claude/skills/latent-affordances/SKILL.md`, `.claude/skills/ask-with-consequences/SKILL.md` and `.claude/hooks/block-owed-verification.sh`. With the lanes layer, it also writes `scripts/hooks/lane-first-guard.mjs`. The `--with-verify-owed` flag writes the hook alone.
- `--with-docledger`: its section in `LANES.md`, `scripts/check-docledger-step.mjs`, `scripts/lib/git-env.mjs` and `scripts/lib/git-reachable.mjs`. It needs the lane parts.

The manifest names some of these files differently:

- `ci/gates.yml` is `.github/workflows/gates.yml`.
- `hooks/block-owed-verification.sh` is `.claude/hooks/block-owed-verification.sh`.
- `skills/<name>/SKILL.md` is `.claude/skills/<name>/SKILL.md`.
- `docs/PROCESS.md` is the process section in `CLAUDE.md`, or in the file that you give to `--doc`.
- `hooks/lefthook-chain.sh` is the chained hook. The installer writes it where bd owns the hooks.
- `memory/MEMORY.md` is never written. The installer prints where it goes.

### The process section

`--with-ai` writes the process section into `CLAUDE.md`, or into the file that you give to `--doc`. It sits between the lines `<!-- repo-gates:process -->` and `<!-- /repo-gates:process -->`. To remove it, delete those two lines and what is between them.

### Git hooks

`lefthook install` writes hooks into `.git/hooks`. To remove them, run `npx lefthook uninstall`. Where bd owns `core.hooksPath`, the installer leaves the shims of bd as they are. It adds its own hook files beside them as `<hook>.old`, and as the hook itself where bd has none. Each of these files holds the line `# repo-gates:lefthook-chain`. Delete the files that hold it.

### Edits to files you own

The installer edits these five files, and only to add the entry that it owns. The section on host files below states the rule for these edits once. To remove an edit, delete the entry.

| file | entry | to remove it |
|---|---|---|
| `package.json` | `scripts.gates` = `bash scripts/gates.sh` | delete the line |
| `.claude/settings.json` | two `hooks.PreToolUse` entries: the `verify-owed` hook and the lane-first guard | delete those entries |
| the oxlint configuration | `ignorePatterns` entries for the files it installed | delete the entries |
| `biome.json` | `files.includes` entries: `**`, `!tools/oxlint/anti-slop` and one `!` for each path that bd owns | delete the entries |
| `tsconfig.json` | `exclude` gets `tools/oxlint/anti-slop`, and `compilerOptions.types` gets `"node"` | delete the entries |

The installer never edits `pnpm-workspace.yaml`. It prints the entry that you add by hand. The `/setup-gates` skill writes more files than the installer does, such as `docs/reviews/.gitkeep`. Its steps list them.

## Known issues

These are the open problems that a user can meet.

- On some hosts, Vite prints a warning about its native configuration loader for `tests/drift-referents.vitest.config.ts`.
- The `mirrors`, `test-clones` and `type-laundering` gates parse with `oxc-parser` 0.161.0, the version that their output is measured against. The setup skill adds that version with the drift layer. Two cases stop it: the owner declines the parser, or the Node of the host is below `^20.19.0 || >=22.12.0`. A host without the parser gets these three gates left out. Another version stops them as BROKEN.
- On npm hosts, the gates call tools with `npx <tool>`. In one run, `npx` resolved a different package than the host declares. This happened three times. It did not repeat in later calls, and the cause is unknown.
- Some wording in the tailor step of the skill is false or incomplete. For example, some code snippets in it fail the `type-check` gate with error TS2835 (an import without a file extension). Read each snippet before you paste it.
- Some in-place edits of host files do not keep the indentation of the file. Read the diff after the install.
- The `gates.yml` workflow does not fail with a clear message for a pull request with an empty head sha. It also uses `actions/checkout` at the tag `v4`, not pinned to a commit.
- The proof recipes in step 6 of the skill have two small gaps. One is unclear wording about the reset step. The other is a plant file that is an unused import. The unsafe fixers of oxlint and biome empty it. The hooks of the installer use only safe fixes.

## The one rule for host files

repo-gates edits a host-owned file only to add its own entry, such as a hook, the `gates` script or an ignore entry for its files. The edit is a textual insertion that keeps every other byte. It happens only where the edited file reads back with the entry in it: strict JSON, no `extends`, and a layout that the insertion can follow. Anywhere else, repo-gates writes nothing and prints a note with the exact entry for you to add by hand. A file or an entry that the host already owns is always a note, `--force` included.

### What the report prints for host files

Examples of a file or an entry that the host owns are a different `gates` script, a `biome.jsonc` and an `oxlint.config.ts`.

Every run prints one line for each file under `host files:`. The line has one of three shapes:

- `<file>: added <entry>` (`WOULD add` under `--dry-run`).
- `<file>: NOT edited (<reason>). Add: <entry>`.
- `<file>: present (<what>)`, where the entry is already there and nothing is written.

The five files are `package.json`, `.claude/settings.json`, the oxlint configuration, `biome.json` and `tsconfig.json`. The entries are `scripts.gates`, `hooks.PreToolUse`, `ignorePatterns`, `files.includes`, and `exclude` with `compilerOptions.types`, in the same order.

The test suite runs the real Biome 2.5.12, oxlint 1.82.0 and tsc 5.9.3 and 6.0.3 on each added entry. Claude Code cannot run there. A byte compare and a re-parse hold its reading of `.claude/settings.json` instead.

## What it installs, and why each piece exists

Every gate here was written after a specific failure. The failure is in the header comment of the file that fixes it.

### The gate set and the stamp: `scripts/gates.sh` and `scripts/check-gates.sh`

The gate set runs as a command. The `pre-push` hook is a millisecond check that the gate set passed on this exact commit. Git resolves the remote refs before it invokes `pre-push`. A long hook leaves that connection idle, and the push dies of SIGPIPE (exit 141) after it transferred nothing. Every command shows green, and git prints no message, because a signalled process has none. A stub hook of `sleep 120; exit 0` reproduces it. `sleep 40` does not.

The stamp refuses a dirty tree. It also refuses a stamp that does not name `HEAD`. The stamp fails closed. In case of doubt, it refuses.

### CI: `.github/workflows/gates.yml`

CI runs `bash scripts/gates.sh --ci`. It runs the same list, in the same file, so a gate that you add to `scripts/gates.sh` runs in CI the moment it lands. `--ci` writes no stamp. It skips only the gates named in `CI_SKIP_NAMES`, each with a reason in `CI_SKIP_WHY`. Each skip prints as a visible `skip (ci)` row. A skip that names something that is not a gate, or a skip with no reason, stops the run as BROKEN. The list ships empty.

The workflow installs with the detected package manager. It uses the lockfile-enforcing form where a lockfile exists. It triggers on the branch that the repository has. The installer writes it by default. It keeps an existing file of that name unless you pass `--force`.

On a pnpm host that has lefthook as a dependency, that frozen install exits 1 on pnpm 11 and 12 with `ERR_PNPM_IGNORED_BUILDS`. This was measured on 11.29.0 and 12.12.0. On pnpm 10.34.9, the install only warns. The cause is that the postinstall script of lefthook is an unapproved build script. The installer prints a note with the one change that clears it: `allowBuilds:` / `lefthook: false` in `pnpm-workspace.yaml`. The installer writes nothing itself. The workflow needs no other change.

### The `ci-skips` gate: `scripts/check-ci-skips.mjs` and `scripts/lib/gate-names.mjs`

The `ci-skips` gate is always in the set. It applies three rules to the gate set itself:

- A gate whose script imports `@playwright` must be a named CI skip. It passes on every developer machine and fails on every CI run, so no local test can catch it.
- A `check:*`, `lint:*`, `verify:*` or `verify-*` script in `package.json` must be run by a gate row. Otherwise the exemption list `NOT_A_VERIFIER` of the gate script must name it, with a reason. The gate lists a script whose name ends in `:fix` or `:write` as not counted.
- A `scripts/check-*` or `scripts/verify-*` file follows the same rule. Its exemption list is `NOT_A_GATE_SCRIPT`.

A name in one exemption list does not exempt the other kind. A bare `verify`, `lint` or `check` script is not counted. A name with no separator after `verify` is not counted either. A check that nothing runs can sit red for weeks while every gate run is honest and green.

In an existing repository, this gate can be red on the first run. An ungated `lint:css` script is enough. The installer runs the gate once and prints what it found.

### Gate output: BYPASS and SKIP

A gate can end its output with a `BYPASS: <why>` or `SKIP: <why>` line and exit 0. The runner prints that row as `BYPASS` or `skip` instead of `ok`. It records the row in the stamp, and `scripts/check-gates.sh` repeats it at push time. `scripts/lib/git-env.sh` clears a leaked `GIT_DIR` before either script asks git where the stamp lives.

### Git hooks: `lefthook.yml`

The `pre-commit` fixers run one after the other, never in parallel. Two passes that rewrite the same staged files in parallel let the pass that writes last silently discard the fixes of the other.

`pre-merge-commit` exists because git runs that hook, not `pre-commit`, for a clean merge made by `git merge`. Without it, nothing lints a real three-way merge. Two branches can each add one far-apart change that is clean alone and broken together. Git merges them with no conflict, and the merge lands unchecked.

The `lint` job runs Biome, else ESLint, else oxlint. An oxlint beside Biome or ESLint gets its own `oxlint` job. A Prettier or oxfmt host gets a `format` job. The format check of Biome already covers the format. A merge job never writes. If no linter is detected, the installer writes no lint job and tells you so. It does not hand you a hook that runs `true`. The plan then offers `oxlint` (see "A host with no linter or formatter" below). With the board layer, the hook also runs `review-undone` (below).

### A host with no linter or formatter

The installer offers a linter and a formatter to a host that has none. It never gives one, because repo-gates installs no package. With no Biome, ESLint or oxlint, the plan has an `oxlint` row. With nothing that formats and no ESLint, the plan has an `oxfmt` row. An ESLint host gets no `oxfmt` row, because ESLint can format through a plugin that detection cannot see.

The rows are separate, so the owner can take one and not the other. After each install, the setup skill runs `oxlint --fix` or `oxfmt --write .` over the tree, in a commit of its own. Without that pass, a tree that the tool never checked is red at the install commit.

### Prettier, oxfmt and plain oxlint

The installer detects Prettier, oxfmt and plain oxlint the way it detects Biome and ESLint: by what the host has. It never asks. Each gets a gate row and, where the tool can write, a `pre-commit` fixer on the staged files. The fixers are sequential (`stage_fixed`), with lint fixers first and the formatter last.

| detected by | gate row | pre-commit fixer | merge job |
|---|---|---|---|
| a `prettier` dependency, a `prettier` key in `package.json` or `package.yaml`, or a configuration that Prettier 3 reads (`.prettierrc`, `.prettierrc.{json,yaml,yml,json5,js,cjs,mjs,ts,cts,mts,toml}`, `prettier.config.{js,cjs,mjs,ts,cts,mts}`) | `prettier-check`: `prettier --check .` | `prettier --write --ignore-unknown` | `format` |
| an `oxfmt` dependency, or `.oxfmtrc.json`, `.oxfmtrc.jsonc`, `oxfmt.config.ts`, `oxfmt.config.mts` | `oxfmt-check`: `oxfmt --check .` | `oxfmt --write --no-error-on-unmatched-pattern` | `format` |
| an `oxlint` dependency or an `.oxlintrc.json`, with no anti-slop setup, or with the anti-slop setup and no Biome or ESLint | `oxlint-check`: `oxlint --deny-warnings` | `oxlint --fix --no-error-on-unmatched-pattern` (safe fixes only) | `lint` (or `oxlint` beside Biome or ESLint) |

The gate uses `--deny-warnings` because every rule that oxlint runs by default is a warning. This was measured on 1.82.0 and 1.96.0. A bare `oxlint` run reports a `debugger` statement and exits 0. A gate like that cannot go red.

Beside Biome or ESLint, the anti-slop `slop-check` is the only oxlint row. Where nothing else lints, `oxlint-check` and its fixer and merge job come too. The reason is that `slop-check` runs bare `oxlint`, which no default rule turns red, and no merge job runs it.

The Prettier and oxfmt installs print a one-time format command for the files that `init` wrote. The Biome install does the same. Both tools read `.prettierignore`, so the lines that keep them off the files of bd go there. repo-gates writes no ignore file.

### Two formatters over the same files

Two formatters over the same files undo each other. This was measured: after `biome check --write`, `prettier --check` and `oxfmt --check` both exit 1, and the reverse is also true. The installer therefore wires one formatter, in a fixed order: Biome, then oxfmt, then Prettier. The others get no gate row and no fixer. The install prints a `formatters:` note that names them.

A Biome whose `biome.json(c)` turns its formatter off (`"formatter": { "enabled": false }`) is a linter beside the real formatter, and the installer wires both. A configuration that it cannot read counts as a formatting Biome.

### Who owns the hooks

`init` reads `core.hooksPath` before it writes anything. `--dry-run` prints what it found. What `init` does depends on who owns the hooks:

- Unset (the own directory of git): `init` runs `lefthook install`. If that directory already holds a hook that is not a lefthook hook, at a name that `lefthook.yml` declares, `init` refuses and names the file. `lefthook install` renames that hook to `<hook>.old`, where git never runs it. `init` leaves a hook at any other name alone and prints a note.
- The `.beads/hooks` of bd, or the shims of bd in the own directory of git (`bd hooks install` with no flag, `core.hooksPath` unset): `init` keeps the shims of bd byte for byte. Lefthook runs behind them, as `<hook>.old`, or as the hook itself where bd has none. bd runs the `<hook>.old` file as its chained hook and returns its exit status.
- A path where every hook is a lefthook hook: `init` runs `lefthook install --force`.
- Anything else: `init` refuses by name, exits with a non-zero code and writes nothing.

The "anything else" case covers these hosts:

- a host with husky
- a host with a custom directory
- a bd layout that the installer does not recognize
- a bd shim with a line outside its BEGIN..END section that is not `#!`, a blank line or a comment
- the directory of bd, seen from a linked worktree

In the last case, `init` leaves the work to the main checkout. To install the rest and wire the hooks yourself, run again with `--no-lefthook`.

Without `bd` on the PATH, the shims of bd run nothing. A push with no gate stamp then goes through. The own hooks of repo-gates and `scripts/gates.sh` warn on stderr and suggest that you install bd. They do not block. CI remains the backstop. The hook-receipts gate is also a backstop on an install that has it.

The shims of bd in `.git/hooks` are not tracked or shared. Each clone needs `bd hooks install` and `init` run in it.

### Hook receipts

Hook receipts apply to repositories where lefthook is a dependency. A `commit-msg` job (`scripts/hook-receipt.sh`) writes a `Hook-Receipt:` trailer into every commit whose commit-stage hooks ran. The `hook-receipts` gate (`scripts/check-hook-receipts.mjs`) refuses a branch that carries a commit without one. Such a commit comes from `--no-verify`, `core.hooksPath` or a server-side merge.

Commits up to and including the one that lands the install are not owed a receipt. By default, the gate derives that cutoff (the oldest commit that added the hook script) and says so on every run. To pin the cutoff, run `init` with `HOOK_RECEIPTS_CUTOFF=<sha>`, or edit the constant. `scripts/hook-receipt-exceptions.json` ships empty. The gate honors an entry only for a commit that is already on the published ref. `PUBLISHED_REF=<ref>` at `init` sets that ref. The default is the HEAD branch of `origin`.

The installer installs no receipts in three cases: lefthook is not a dependency, you pass `--no-lefthook`, or `lefthook.yml` already has its own `commit-msg` block. The install says which case applies.

### The e2e integrity gate: `scripts/e2e-integrity.sh`

This script belongs to the lanes-e2e layer (`--with-lanes` with Playwright). It compares the set of spec files on disk with the set that Playwright lists. It does not test `count > 0`. One stray non-Playwright test in the spec directory killed discovery for a whole suite while every targeted run kept passing. The gate was dead, and nothing said so.

Playwright itself says which files are the specs. The gate runs `playwright test --list --reporter=json` and reads the resolved `testDir`, `testMatch` and `testIgnore` of each project from the report. It walks each `testDir` the way Playwright does. It matches the files with the own matcher of Playwright, loaded from the installed Playwright of the host. The gate never reads the configuration as text. It compares files by path, not by file name.

The gate runs Playwright from the directory of the configuration. It looks for `playwright-core` from that directory upward, as Node does. If it finds none, the message names each directory that it searched.

These rules decide what the gate checks:

- If `E2E_CONFIG` and `E2E_SPEC_GLOB` are not set and the repository root has no `playwright.config.*`, the gate has nothing to check. It passes and does not start Playwright.
- If only `E2E_SPEC_GLOB` is set, the gate runs Playwright with its defaults.
- If `E2E_CONFIG` names a file that does not exist, the gate fails.
- If the report lacks those fields, or the Playwright of the host cannot give its matcher, the gate fails. It does not guess a set.
- If the configuration sets no `testDir`, Playwright applies `.gitignore`. Otherwise it does not. The report cannot tell a missing `testDir` from `testDir: '.'`. Take a `testDir` that is the directory of the configuration, and a spec file that only `.gitignore` drops and Playwright does not list. The gate then fails and names `E2E_SPEC_GLOB`.

`E2E_SPEC_GLOB=<glob>` names the set by hand and wins over the configuration. The gate runs as a row of `scripts/gates.sh` and reads no configuration file of its own, so the variable goes in that row: `"E2E_SPEC_GLOB='<dir>/*.spec.ts' bash scripts/e2e-integrity.sh"`.

### The e2e freshness set

The e2e freshness set belongs to the lanes-e2e layer (`--with-lanes` with Playwright). `scripts/e2e-full.sh` runs the whole suite under the e2e lease. It is the only writer of a per-worktree e2e stamp. The `e2e-freshness` gate (`scripts/check-e2e-freshness.mjs`) refuses a tree that differs from the stamped tree in anything that the browser can reach. `WATCHED` in `scripts/lib/browser-reach.mjs` lists those paths, and the installer derives it from the paths that exist.

The gate also holds a failure-count ratchet in `scripts/e2e-baseline.json`. It checks the claim and never runs a browser. It is a named CI skip. The baseline ships unseeded, so the row reads `skip` until a first sweep is recorded. To record it, run `bash scripts/e2e-full.sh`, then `node scripts/check-e2e-freshness.mjs --write --raise-baseline`.

`scripts/app-identity.mjs` states which app and port a sweep measured. State the port with `E2E_DEFAULT_PORT=<port>` at `init`. `scripts/e2e-lease.sh` comes with the freshness set. `tests/e2e/lease-check.ts` holds the lease check that your Playwright `globalSetup` is meant to call first. The install prints the line to add, because repo-gates does not edit a runner configuration.

### The anti-slop plugin: `tools/oxlint/anti-slop/`, `.oxlintrc.json` and the `slop-check` gate

This applies to repositories where `oxlint` and `@oxlint/plugins` are both dependencies. The installer copies a vendored oxlint plugin of type-honesty rules into the repository. A stub that ends `as unknown as RealType` tells the compiler to stop checking. A test double then falls behind the type it stands in for, and nothing says so until after a merge. `anti-slop/no-chained-type-assertions` makes that an error.

An oxlint configuration that already exists keeps its rules and plugins. If it does not load the plugin, the installer prints the keys to merge and withholds the gate until it does. Without the plugin, `slop-check` is a green tick for nothing. The installer withholds the pre-commit `slop` job too, and the note prints the job to add. After you merge the keys, a re-run adds the `slop-check` row to `scripts/gates.sh`. If your `pre-commit` block lacks the job, the re-run prints it again.

The configuration lints the files that `init` installs with its own rules, and those files were not written for them. This is true whether or not the configuration loads the plugin. The `slop` job and `slop-check` run oxlint over the whole tree. The `ignorePatterns` entries keep the installed files out. The entries are installer paths only, never a glob over `scripts/` or `tests/`. The installer adds them to a strict-JSON `.oxlintrc.json`. For any other configuration, it prints them as a note (see the rule above). A host whose own configuration produced 769 errors in the installed files had none left with those entries. This was measured on oxlint 1.94.0.

The installer does not touch a configuration that `init` wrote itself. A configuration that already lists every entry as an exact string in `ignorePatterns`, with no `!` element after it, is `present`. The installer does not judge a glob. A file that you edited or reformatted since the install is not listed. Add its path yourself.

Oxlint reads configurations below the root too. This was measured on 1.82.0 for `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.*` in a directory. The closest configuration governs a file. The entries of the root therefore do not keep the installed files in that directory out of the lint. Each such configuration (a nested `.oxlintrc.json`, for example) is one more host file under the rule above. It gets the entries of the installed files that it governs, relative to its own directory, because oxlint reads a nested `ignorePatterns` from there. It also gets its own `host files:` line with its path. A nested configuration in a directory that holds no installed file is never read or written.

The files of the plugin import each other with `.ts` extensions, so `tsc` rejects them (TS5097). If the repository has a `tsconfig.json`, `init` adds the plugin directory to its `exclude` (the rule above). If there is no `exclude`, the new one also carries the defaults that an explicit `exclude` replaces, and `outDir`. A `tsconfig.json` with comments, trailing commas or `extends` gets the note.

`biome.json` gets `files.includes` entries `!tools/oxlint/anti-slop` and one `!` for each path that bd writes, such as `.beads` and `AGENTS.md`. They go behind its first positive pattern, because before it they match nothing (measured). With `oxlint` but no `@oxlint/plugins`, the installer installs nothing and names the package to add. The plugin needs Node 22.18 or later (or Bun) to load its `.ts` entry. See `tools/oxlint/README.md` once it is installed.

### Node types

The installed `tests/**/*.ts` helpers import `node:fs`, `node:os` and `node:path`. The `type-check` gate therefore needs node types. The installer installs no package, and the package alone is not the whole answer. TypeScript 6 changed the default of `compilerOptions.types` to `[]`. It therefore loads no `@types` package by itself ([release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html)). This was measured with a real tsc: `@types/node` installed and not listed gives TS2591 on 6.0.3 and none on 5.9.3. A `types` list without `node` unloads it on any TypeScript. A `types` set only in an `extends` base counts. A `types` of its own replaces the inherited list and is not merged.

The plan therefore asks one question: does this TypeScript load the package? The answer is `detected.nodeTypesLoaded`, from `nodeTypesLoad` in `lib/plan.js`. It uses the installed major version, else the largest one that the declared range allows. It reads `types` as text, through `extends` to a relative path or to the `tsconfig*.json` of a package.

The package can be there and not loaded. Then `tsconfig.json` gets a host-files row: `compilerOptions.types` += `"node"`. This is an edit for strict JSON with no `extends`, and a `NOT edited` note for any other file. A note for an inherited list gives the whole list, with `"node"` in it. A configuration that cannot be read, such as an `extends` that cannot be followed, gets a note that says so. The installer guesses nothing. Where the package is absent, the `node-types` missing-package row stays, and the same `tsconfig.json` row follows its install.

`bun-types`, `@types/bun` and `"types": ["bun"]` load the types of node in the same way (measured on 6.0.3). So does `"types": ["*"]` on 6 and later.

### Temporary directories: `scripts/check-temp-dirs.mjs`

This gate applies to vitest or Playwright repositories. A test must not call `mkdtemp` or `tmpdir` itself. It gets its directory from a helper that removes it. The gate bans the call. It does not ask whether the file cleans up. Cleanup in a branch that never runs passes that kind of test. It still fills `$TMPDIR` until timing-sensitive suites fail for a reason that reads as a regression.

The installer installs one helper for each detected runner: `tests/helpers/temp-dir.ts` (vitest) and `tests/e2e/temp-dir.ts` (Playwright). The gate is on by default. In an existing repository whose tests call `mkdtemp` or `tmpdir`, it is red on the first run. Each hit is a real leak site. You fix it by switching that test to the helper. In a new project with no test file yet, the gate exits 0 and says that it holds nothing. Its row in the gate run reads `skip`, not `ok`.

### Baseline commits: `scripts/check-baseline-commits.mjs`

The installer writes this script with `--with-drift`, or where `scripts/*.json` already holds a ratchet baseline. The commit that a baseline records beside its numbers must be reachable from HEAD. A squash merge dissolves the commit that a branch stamped. That leaves numbers attributed to a tree that nobody can check out. An unseeded baseline (`null`, with nothing beside it) is green and listed as such.

### The board layer

The board layer is `--with-board`. It needs `bd` on the PATH and a `.beads` directory. repo-gates never runs `bd init`. Open work is `bd` issues with the label `board`. Four cells in `board.*` metadata describe each issue. The gates judge the board through a tracked snapshot, `docs/board.jsonl`.

Two gates read the board. `board-sync` (`scripts/board-sync.mjs`) compares the snapshot with `bd`. It is strict on the main branch and a `BYPASS` row on a lane. CI skips it by name, with the reason that a runner has no `bd`. `parked-items` (`scripts/check-parked-items.mjs`) ratchets the size of the board and its rows without a condition. It refuses a row with no condition. It fails as soon as a condition comes TRUE. `docs/PARKED.md` holds the grammar.

The snapshot and `scripts/board-baseline.json` ship empty. `parked-items` reads `skip` only while three things are true. The board has no row. No suppression file is scanned. No parked marker exists except its canary. It reads `ok` on a host whose lint configurations or allowlists the installer listed, because the installer measured those and the canary.

Two more gates read reports, not `bd`. `review-undone` (`scripts/check-review-undone.mjs`, also the `pre-merge-commit` job) refuses an item under a `## Left undone`, `## Deferred` or `## Owed` heading in `docs/reviews/` or `docs/lanes/`. It refuses an item that does not end in `-> board: "<phrase>"`, `-> fixed: <sha | path "anchor">` or `-> dismissed: <reason>`. The per-file ratchet is `scripts/review-undone-baseline.json`, which ships empty. `lane-pending` (`scripts/check-lane-pending.mjs`) refuses `PENDING`, `TBD` or `TODO(measure)` outside a code fence in `docs/lanes/`. With no report there, each gate reads `skip`.

Without the prerequisite, `--with-board` exits 1, writes nothing and says which half is missing.

### The ai layer

The ai layer is `--with-ai`. The flag `--no-ai` is still accepted and changes nothing. The layer is off by default, and the installer neither removes nor refreshes a layer that is already on disk on that run.

The layer writes the process section in `CLAUDE.md` or `AGENTS.md`. The section says how much process a change needs, the acceptance criteria, the gate set and merge-locally. It covers the open-work and parallel-lanes parts only where the board layer and the lanes layer are installed. Markers delimit the section, so a re-run updates it instead of stacking a second, drifting copy.

The layer merges PreToolUse hooks into `.claude/settings.json` (the rule above). A file that is not strict JSON gets a note that also stops the install, because the installer installs the hook scripts to register them. The hooks are the `VERIFY-OWED` hook and, with the lanes layer, `scripts/hooks/lane-first-guard.mjs`. The second hook refuses an edit by an agent to `src/` or `scripts/` in the main checkout.

Six project skills go in `.claude/skills/`. The steps for a large or risky change are in one of them, `delivery-loop`, so they load only when a task needs them. The installer does not write a memory seed. Claude Code keeps project memory outside the repository, so the install prints where the seed goes. With the board layer there is no seed to place: bd's block in `CLAUDE.md` says to keep facts with `bd remember`, and the process section says the same. The install note says so.

### The docledger layer

The docledger layer is `--with-docledger`. [docledger](https://github.com/voiji/docledger) is a separate tool, published on npm as `docledger`. A model reviews the docs and comments of a change, and a program checks the citations in its answer.

The layer adds one section to `LANES.md`: "Last step of a lane: docledger". The section says how a lane reviews the docs and comments that it changed before its branch merges. With the ai layer, the parallel-lanes part of the process section points at it. It also adds the `docledger-step` gate row and a `pre-merge-commit` job, both `node scripts/check-docledger-step.mjs`. A lane that changes anything outside `docs/lanes/` needs a line `docledger: reviewed <sha>` in a tracked lane report, where `<sha>` is the lane's last commit before the report. The gate refuses the lane when no line names a commit of its history, or when a path outside `docs/lanes/` and `.docledger-dismissed.jsonl` changed after that commit. It reads git only and calls no model, so it runs in CI too. It checks that the step was recorded, not that the review ran or what it found: an agent can write the line by hand.

The step follows `node_modules/docledger/skills/docledger/SKILL.md`, so the host needs `docledger` as a devDependency, and the machine needs Bun 1.4.4 or later for its checker. The step calls no model of its own: the agent that runs it, or a subagent it starts, is the reviewer, so any agent can run it. If the package is missing, the plan offers it as a `missingPackages` row of the layer, with the install command of the host. The installer also prints a note. Inferred mode does not install it.

The section lives in `LANES.md`, so the layer needs the lane parts of `--with-lanes`. Without them, the install leaves it out and its line names `--with-lanes`. Where `LANES.md` exists and lacks the section, the install appends the section to the end of the file.

`--all` does not add the layer. A re-run keeps it once `LANES.md` holds the heading of the section.

An older repo-gates installed this layer as a `docledger` gate row that ran the script scripts/check-docledger.mjs. This payload no longer ships that script, and docledger dropped the command it ran. Where the script is on disk, a re-run keeps the layer on, and its note names what to remove by hand: the script, and the `docledger` entries of `NAMES`, `CMDS`, `CI_SKIP_NAMES` and `CI_SKIP_WHY` in `scripts/gates.sh`. The installer never deletes a host file.

### The four gates of `--with-drift`

The four gates in `scripts/gates.sh` are `mirrors`, `test-clones`, `type-laundering` and `breakpoints`. They hold the same kind of fact as `tests/drift-referents.test.ts`, at a different grain:

- `mirrors` covers a description of agreement between two copies.
- `test-clones` covers structurally identical test doubles that can silently redefine a contract.
- `type-laundering` covers a cast that switches off the only thing that keeps a double in step with what it doubles.
- `breakpoints` covers a viewport number with no symbol for any of the above to see.

The first three parse with `oxc-parser`, not with the `typescript` package, so a TypeScript 7 host keeps them. The installer installs them only where `oxc-parser` 0.161.0 is there. That means installed at that minor version, or, with nothing installed, declared as `0.161.0`, `^0.161.0` or `~0.161.0`. The body text that they compare is the text that the TypeScript 6 printer gave, rebuilt from the oxc tree. Another 0.x minor version can change that tree, so another version stops them as BROKEN.

Without the parser, the installer leaves the three gates out and names the exact install command. A re-run keeps the gates that an earlier install left on disk, with their gate rows. When the setup skill installs the drift layer, it adds the parser by default. The owner can decline it.

These three gates need Node `^20.19.0 || >=22.12.0`, the range that `oxc-parser` supports. That floor is higher than the `>=18` of the rest of the gate set. The Node that the installer judges is the pin of the host. The pin is the first of these:

- `.nvmrc`
- `.node-version`
- the `nodejs` line of `.tool-versions`
- `volta.node` in `package.json`
- `engines.node` in `package.json`

With no pin, the installer judges the Node that runs it. On an older Node, the installer prints a note, and the skill does not add the parser. A pin that is a range or an alias (`>=18`, `lts/*`) cannot be judged. Then the skill adds the parser, and the installer prints a note with the range. See `scripts/lib/repo-root.mjs` and `scripts/lib/ts-decls.mjs`.

They read `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` and the `<script>` block of `.svelte`. `type-laundering` reads only the four TypeScript extensions, because a `.js` test file has no type assertions. So the components and `.test.tsx` files of a React host are read. The list lives once, in `ts-decls.mjs`.

They parse `.tsx` as TSX, and `.ts`, `.mts`, `.cts` and the `.svelte` script block as TypeScript. They parse `.js`, `.jsx`, `.mjs` and `.cjs` as JSX, so a `.js` file that holds JSX is read. A `.js`, `.mjs` or `.cjs` file that holds TypeScript angle-bracket syntax is not valid JavaScript. Examples are the cast `<T>x` and a generic arrow with a bare type parameter, `<T>(x) => x`. Such a file now stops the run as BROKEN, where it parsed before.

`breakpoints` reads CSS and JS text only and needs neither.

`test-clones`, `type-laundering` and `breakpoints` keep a ratchet baseline that repo-gates ships empty, because it does not know the history of the repository. On an unseeded tree, each gate reports its counts as informational while it finds none. Each of the three exits 1 on the first finding that it counts. To seed a baseline, run `--write --raise-baseline` on a clean, committed tree. The header of each script has the details.

After the seed, a scan that finds zero is BROKEN, because a scanner that stopped walking finds zero too. If you really removed every clone or every laundering site, record it with `--write --accept-empty="<why>"` on a clean tree. The reason goes into the `note` field of the allowlist. `breakpoints` has no such flag, because zero there means that the scanner missed a new syntax.

`mirrors` holds whatever `/** @mirrors <path>#<symbol> */` annotations already exist, and needs none to start.

## Options

- `--with-board`: the board layer (see "The board layer" above). Without `bd` on the PATH and a `.beads` directory, it exits 1 and writes nothing.
- `--with-ai`: the ai layer (see "The ai layer" above). It adds the process section, the PreToolUse hooks and six project skills. The `VERIFY-OWED` hook comes with it.
- `--with-lanes`: the whole lanes-e2e layer (see "What `--with-lanes` installs" below).
- `--with-drift`: the drift guard and four gates (see "What `--with-drift` installs" below).
- `--with-docledger`: the "Last step of a lane: docledger" section in `LANES.md` and the `docledger-step` gate row (see "The docledger layer" above). It needs the lane parts of `--with-lanes`, and `--all` does not add it.
- `--with-verify-owed`: a Claude Code `PreToolUse` hook that blocks `git merge` and `git push` while any document carries an active `VERIFY-OWED` marker. The marker is the word with two asterisks before it. `--with-ai` installs the hook too. This flag installs this one hook alone.
- `--all`: every layer whose prerequisite is present, plus `--with-drift` and `--with-verify-owed`. It does not add docledger. It prints one line for each layer that it leaves out, and why. Only board has a prerequisite that refuses the flag.
- `--no-ai`: accepted so that old commands run. It changes nothing, because ai is off by default. It removes nothing and leaves the ai files of a host that has them as they are on that run. With `--all`, it keeps ai out of the set.
- `--doc <path>`: the file that gets the process section.
- `--no-lefthook`: leave `lefthook.yml` alone.
- `--dry-run`: plan only.
- `--force`: overwrite existing files. It never overwrites a host file that the rule above says to note.
- `--refresh <path>`: overwrite that one installed file with the version of this payload. You can give the flag more than once. `scripts/lib/ts-decls.mjs` and the `mirrors`, `test-clones` and `type-laundering` check scripts are one unit. A `--refresh` of any one of them refreshes all four.
- `--plan-json`: the plan as one JSON object on stdout, with nothing written (see "`--plan-json`" below).

### What `--with-lanes` installs

- `scripts/lane.sh` makes a lane. It bases the lane on the invoking HEAD. `rm` stops whatever listens on the port of the lane, and `prune` removes lanes that are merged into `LANE_MAIN`.
- Another tool can put its own worktree at the same `<parent>/<repo>-<lane>` path, with a `.lane-env` of its own. If the `.lane-env` of a lane has an `export E2E_PORT=` line, `lane.sh` counts the lane as its own. Every version of `lane.sh new` wrote that line. A worktree with no `.lane-env` also counts as its own, because a failed `new` can leave one. For any other worktree, `list` marks the row as not managed here, and `rm` and `prune` leave it and print why.
- `scripts/git-guard.sh` refuses git discard forms in a lane shell.
- `scripts/e2e-lease.sh` is a single-holder lease that uses `mkdir`.
- `LANES.md` holds the board rules. With the board layer, it points to the rules of the bd board in `docs/PARKED.md`. Without the board layer, it holds an in-file board with a "Needs a human" table.
- With Playwright detected, the layer also installs the e2e parts: `e2e-integrity.sh`, `e2e-full.sh`, the freshness gate, red arms and `tests/e2e/lease-check.ts`. Without Playwright, the installer leaves those parts out and prints a line that says so.
- The red-arms gate counts the specs that your Playwright configuration names. It reads `testDir` and `testMatch` as text and never runs them. If the configuration names neither, it uses `tests/e2e/*.spec.ts`. It counts through `scripts/lib/spec-set.mjs`, the same derivation that the freshness reach rows use. If the gate cannot read the configuration as literals, it fails closed. `RED_ARMS_SPECS=<globs>` names the set by hand.

### What `--with-drift` installs

- `tests/drift-referents.test.ts`: every path and every backticked `CamelCase` symbol that a comment names must resolve. Its allowlists are self-cleaning. The test catches "never existed" claims that git contradicts.
- `mirrors`: the body of an `@mirrors` annotation must still equal the body of its target.
- `test-clones`: a ratchet on identical test doubles.
- `type-laundering`: a ratchet on `as unknown as <project-local type>` in tests.
- `breakpoints`: a ratchet on how many places write a CSS media feature.

"What it installs, and why each piece exists" above describes the four gates.

The guard runs in the `drift-referents` gate row through its own vitest configuration. A host `include` that leaves out `tests/` therefore does not hide it. The `test` gate of the host also runs the guard where that `include` reaches `tests/`. The guard is not a pre-commit job. The job was whole-repo, so every commit paid for it, and a gate row already ran it. A dead name therefore goes red at the next gate run, not at the next commit. To see it sooner, run the command that the install note prints.

`tests/drift-referents.test.ts` will fail on the first run in an existing repository. That is the purpose of the test: it reports real dead references. Fix them, or allowlist them with a reason. All three allowlists are self-cleaning, so an entry that stops matching fails and tells you to delete the line.

The four ratchet and mirror gates behave differently on an unseeded install. They ship with no history of the counts of this repository. If a gate finds nothing to count, it exits 0 with "nothing to hold yet" (`mirrors` says "nothing to check yet"). The gate run then shows a `skip` row, not `ok`. If `test-clones`, `type-laundering` or `breakpoints` finds something, it exits 1 against the empty baseline until you seed one. The messages are `NEW CLONE FAMILY`, `NEW LAUNDERING` and `NEW BREAKPOINT`. `mirrors` has no baseline. It exits 1 on any `@mirrors` annotation that is attached to no declaration or no longer matches its target. "What it installs, and why each piece exists" above describes seeding.

The never-claim check is deliberately narrow. It covers the intransitive verb `existed` and the passive voice only. "X never built Y" is a sentence about X doing something, not about X existing. A check that reads it as the latter fails a gate over correct prose.

## `--plan-json`

`repo-gates init --plan-json` takes the flags of `init` and runs the whole install as a dry run. It prints the plan as one JSON object, and nothing else on stdout, instead of the report. A script, such as the `/setup-gates` skill, reads the facts instead of parsing prose. The command writes nothing.

The object carries the same values that `--dry-run` prints: the same gate rows, host-file lines and layer lines. The test suite runs both on each host shape and compares them. The installer still never asks and never picks a layer for you. The object only says what is there and what each flag does.

These keys are in the object:

- `schema`: the value is `3`. It was `2` before the missing-package rows carried `layers`, `fix` and `after`. It was `1` before the plan carried the choices of the host. A change to the meaning of a key, or a removed key, raises it.
- `source`: what the `source:` line states. It holds `version`, `sha`, `uncommitted`, `reason` and `line`. `uncommitted` is a count, or `null`. `reason` says why a sha or a count is missing, or is `null`.
- `root` and `packageManager`: `root` is the repository. `packageManager` holds `name`, `lockfile`, `exec` and `run`. `lockfile` is `null` where npm is only the fallback. `exec` is `npx`, `bunx`, `pnpm exec` or `yarn`. `packageManager` also holds the facts that the stack check of the setup skill needs: `lockfiles`, `managers`, `declared` and `yarnPnp`. `lockfiles` lists every lockfile found. `managers` lists the managers that they belong to. `declared` is the `packageManager` field of `package.json`, or `null`. `yarnPnp` marks a yarn Plug-n-Play host: a `.pnp` file and no `node_modules`.
- `stack`: the verdict of the installer on the stack, so the skill combines no fact itself. It holds `verdict` and `reasons`. `verdict` is `supported`, `refused` or `stop`. With `refused`, nothing is installed. With `stop`, the one reason is that there is no lockfile yet. `reasons` holds one text for each reason. The reasons are more than one lockfile family, typescript not a dependency, no `tsconfig.json`, a yarn Plug-n-Play host and no lockfile.
- `detected`: one boolean for each tool that the `detected` line of the report names. The tools are `biome`, `eslint`, `prettier`, `oxfmt`, `typescript`, `vitest`, `playwright`, `oxlint` and `lefthook`. It also holds `bd`, `beads`, `effect`, `typescriptPackage`, `tsconfig`, `nodeTypes`, `nodeTypesLoaded`, `typescriptCompilerApi` and `oxcParser`. `tsconfig` means that a `tsconfig.json` is there. `nodeTypes` is a package name or `null`. `nodeTypesLoaded` means that the package is there and this TypeScript loads it. It is false on TypeScript 6 without `node` in `types`. `typescriptCompilerApi` means that the installed `typescript` exposes the JS compiler API. No gate needs it now. `oxcParser` means that `oxc-parser` is there at the version that `mirrors`, `test-clones` and `type-laundering` are measured against.
- `layers`: one entry for each of `lanes`, `board`, `ai`, `drift` and `docledger`. Each entry holds `flag`, `on`, `removable`, `onDisk`, `prerequisites` and `partsLeftOut`. `on` is the value as this run resolved it. `removable` is `false` for a `lanes`, `board`, `ai` or `docledger` that is on disk. The installer never removes a layer, so it cannot be left out. `onDisk` holds `found` and the `marker`: a file, or for docledger the file and the heading in it. `prerequisites` holds `met` and `reason`. `partsLeftOut` applies to three layers. For a `lanes` kept from disk without Playwright, it lists the Playwright parts. This is the same list as the `lanes` row of `missingPackages`. Then it lists the lane tooling where `scripts/lane.sh` is not on disk. For `ai`, it lists the lane-first-guard hook where the lane parts are not installed. For `drift`, it lists the gates among `mirrors`, `test-clones` and `type-laundering` that the installer leaves out for want of `oxc-parser` 0.161.0. A gate whose script an earlier install left on disk is not among them. The entries of `lanes`, `board`, `ai` and `docledger` carry the `line` of the report too.
- `hooks`: `owner`, `action`, `layout`, `summary` and `receipts`. `owner` is `default`, `lefthook`, `bd` or `other`. `summary` is the `hooks` line of the report. `receipts` holds `on`, `reason`, `cutoff` and `publishedRef`. `reason` says why receipts are off. It is `no-lefthook-flag`, `lefthook-not-dependency` or `commit-msg-block`. `cutoff` is `null`, because the gate derives it from the install commit.
- `inferred`: the plan that the repository itself asks for. It comes from `lib/infer.js`, one function, so the skill holds no copy of the rules. It holds `lanes`, `board`, `ai`, `drift` and `docledger`, each with `on` and `evidence` (the file or fact that decided it). It holds `packages`, which lists each missing package with `id`, `part`, `answer` and `evidence`. `answer` is the answer in `.repo-gates.json` where the file has one. Otherwise it is `skip`, with one exception: `oxc-parser`. The drift layer adds that package by default. Its `answer` is `install` where the drift layer is inferred on and Node is in the range of the parser or cannot be judged. Otherwise it is `skip`, with the reason as `evidence`. The Node is the pin of the host, else the Node of the installer (see the drift gates above). It holds `flags`, the exact flag list of that plan. `--dry-run` turns `flags` into the layers that `layers` names.
- `hostChoices`: `null` where the host has no `.repo-gates.json`. Otherwise it holds `file`, `layers`, `packages`, `unused` and `unusedWhy`. `unused` holds the package answers that no row reads, kept so that the file can stay as it is. `unusedWhy` gives the reason for each of them in one line. An answer for `typescript` comes from an older repo-gates, whose drift row was `typescript`. It is not read as an answer to the `oxc-parser` row, because it was given for another package, and its `unusedWhy` says so. The owner owns the file and commits it to the host. An example is `{ "layers": { "lanes": "on", "ai": "off" }, "packages": { "@playwright/test": "install" } }`. An answer for a layer is `on` or `off`. An answer for a missing package (by its `id`) is `install`, `skip` or `self`. An answer overrides a rule, and the evidence of the layer names the file. A file that is not JSON (`host-choices-unreadable`) is a refusal. A file that holds an unknown key or value (`host-choices-invalid`) is a refusal too. Only `--plan-json` reads the file. A plain `init` never reads it, and the installer never writes it.
- `missingPackages`: each part that a package which the host lacks leaves out or leaves inert. Each row holds `id`, `part`, `layers`, `packages` and `command`. `id` is the package names, which is how `.repo-gates.json` answers. `part` is `hooks`, `slop-gate`, `drift`, `node-types`, `lanes`, `docledger`, `lint` or `format`. `layers` lists the layers whose flag brings the row: `["drift"]`, `["lanes"]`, `["docledger"]`, or `[]` for core. `command` is the exact install command for the package manager of the host, or `null` on a row with `after`. On pnpm, the `hooks` row has `before`, the `pnpm-workspace.yaml` entry that must come first. The `hooks` row also has `leaves` (the local git hooks and the hook receipts) and `line`. `line` is the one sentence that says the hooks are installed inactive until lefthook is installed.
- The `vitest` row of the drift layer in `missingPackages` has `leaves` too. It lists what vitest brings with it: `scripts/check-temp-dirs.mjs`, the `temp-dirs` gate and `tests/helpers/temp-dir.ts`. It lists the temp-dirs parts only where no Playwright brought the gate already. A fresh dry run after the install then differs by exactly those.
- The `oxc-parser` row of the drift layer in `missingPackages` has `leaves` too. It lists the gates left out (the `partsLeftOut` of the drift layer), and the kept gates that fail without the parser. A kept gate fails without the parser, with one exception. That is a script from a payload before the parser, on a host whose `typescript` still has the JS compiler API. The `command` of the row installs the exact version.
- Without Playwright, a `lanes` row in `missingPackages` names `@playwright/test`. It also holds `leaves`, `then` and `needs`. `leaves` lists the parts that the own line of the lanes layer leaves out. `then` holds the `command` to download the browsers, and the note that the download is a few hundred MB. `needs` says that the host still needs a Playwright configuration and specs before the red-arms gate leaves skip.
- With the docledger layer on and no `docledger` dependency, a `docledger` row in `missingPackages` names the `docledger` package. It also holds `leaves` and `needs`. `leaves` lists `node_modules/docledger/skills/docledger/SKILL.md`, which the lane step follows, and the docledger checker. `needs` says that the machine also needs Bun 1.4.4 or later, because the checker is a Bun script.
- A host with no linter has an `oxlint` row in `missingPackages`, with `part` `lint`. An `@oxlint/plugins` row with `after: "oxlint"` and no command comes after it, because its version must equal the version of oxlint. A host with no formatter and no ESLint has an `oxfmt` row, with `part` `format`. Both rows carry `fix`, the whole-tree pass that the skill runs after the install (`oxlint --fix`, `oxfmt --write .`).
- `hostFiles`: one row for each edit or note under `host files:`. On pnpm with lefthook already a dependency and its build blocked, one row is a note row for `pnpm-workspace.yaml` and its `allowBuilds` entry. Each row holds `file`, `status`, `entry` or `what`, `reason` for a note, and the `line` of the report. `status` is `edit`, `note` or `present`.
- `gates`: the rows of the gate set, with `name` and `cmd`, cheapest first.
- `notes`: the `notes:` list of the report, as strings.

The rules for `inferred` are these:

- `lanes` is on where Playwright is detected (its configuration file or the `@playwright/test` dependency).
- `board` is on where `.beads/` exists and `bd` is on the PATH.
- `ai` is on where `CLAUDE.md` or `.claude/` exists.
- `drift` is on where vitest is detected (its configuration file or dependency).
- `docledger` is never inferred on. Only its flag, or an `on` answer in `.repo-gates.json`, turns it on. It stays off while `lanes` is off, and the evidence says why.
- A layer that is already on disk is on, with its marker as the evidence. A re-run keeps it. An `off` answer for a `lanes`, `board`, `ai` or `docledger` that is on disk is therefore not honored, and the evidence says so.
- A kept `board` whose `bd` is missing stays on without its flag. With the flag, it is a refusal.
- An `on` answer for `board` in `.repo-gates.json` is not inferred on where `bd` or `.beads/` is missing, for the same reason. The evidence says so.
- The same `on` answer for `lanes` without Playwright, or for `drift` without vitest, stands. It is a partial install, and the installer states it.

A refusal prints `{ "schema": 3, "refusal": { "code", "message" } }` and exits 1. It prints nothing on stderr, and not the `fatal:` line of git either. It writes nothing. These cases are refusals, among others:

- `--with-board` without `bd` and a `.beads` directory
- `--with-ai` with `--no-ai`
- a host with no `package.json`
- an unmergeable `.claude/settings.json`

A crash prints no object. A script tells the two apart by whether stdout parses to an object with a `refusal` key.

## Upgrading an existing `--with-drift` install

A reinstall over files that already exist needs `--force`. The flag overwrites `tests/drift-referents.test.ts`. Since the 2026-11-19 re-port, these changes apply:

- The installer renamed the allowlists. `PATH_ALLOWLIST` is now `ALLOWED_PATHS`, and `SYMBOL_ALLOWLIST` is now `ALLOWED_SYMBOLS`. `NEVER_CLAIM_ALLOWLIST` keeps its name. Copy your entries across before you overwrite the file. Otherwise you lose them.
- The guard no longer checks backticked names in markdown. It still checks paths in markdown. It still checks names in code comments.
- An absence marker reaches less. In markdown, a "removed" or "no longer" covers its own sentence, table row or list item. It no longer covers the whole line or paragraph. Citations that it used to excuse can go red.
- `mirrors`, `test-clones` and `type-laundering` now read `.tsx`, `.jsx`, `.mts`, `.cts` and `.cjs`. They also parse `.js`, `.mjs` and `.cjs` as JSX. On a host with such tests or sources, the `test-clones` and `type-laundering` counts can rise after the upgrade, and the gate goes red. Before, a `.js` file that held JSX stopped `mirrors` and `test-clones` as BROKEN. Now the gates read it, so its declarations count for the first time. A `.js`, `.mjs` or `.cjs` file that holds TypeScript angle-bracket syntax is not valid JavaScript. Examples are the cast `<T>x` and a generic arrow with a bare type parameter, `<T>(x) => x`. It parsed before and is now BROKEN. Fix the new findings, or re-seed with `--write --raise-baseline` on a clean tree.
- `mirrors`, `test-clones` and `type-laundering` parse with `oxc-parser` 0.161.0, not with the `typescript` compiler API. Add the parser as an exact devDependency. The installer prints the command. The body text that the gates compare is the same as before, so seeded `test-clones` keys hold. An old-against-new run on 11,402 files compared, for each declaration, the printed body text and its hash, and found no difference in either.
- The files that the gates read differ. oxc refuses some code that is not valid and that the TypeScript parser read: an enum member with a numeric name, `a?.b = 1`, and a regular expression with a repeated flag. Such a file now stops the three gates as BROKEN. A legacy octal literal (`010`) stopped them before and is now read.
- A re-run names `scripts/lib/ts-decls.mjs` and the three check scripts as older than the payload. The four are one unit. A `--refresh` of any one of them refreshes all four. A new check script with an old `ts-decls.mjs` does not run, and the reverse does not run either. Each check script stops as BROKEN on a `ts-decls.mjs` of another version and names the fix. A re-run without the parser keeps the old files and their rows.
- The guard is no longer a pre-commit job. It is the `drift-referents` gate row, with the command `<your exec> vitest run --config tests/drift-referents.vitest.config.ts`. The `<your exec>` is `npx`, `pnpm exec`, `yarn` or `bunx`. A re-run adds that row to an existing `scripts/gates.sh`, unless a row there already runs the same command under another name. A re-run never rewrites a `pre-commit` block that exists, so a `lefthook.yml` that an earlier install wrote keeps its `drift-referents` job. The re-run prints a note that names the job. When `scripts/gates.sh` runs the guard, you can delete the job. When it does not (a re-run that could not read `scripts/gates.sh`), keep the job until you add the row.
- Before that, the pre-commit job ran the guard through `tests/drift-referents.vitest.config.ts`. The old job line was `vitest run tests/drift-referents.test.ts --silent`. It printed `No test files found` and refused every commit on a host whose vitest `include` leaves out `tests/`. This was measured on vitest 3.2.7, 4.1.12 and 5.1.2. A `lefthook.yml` that an earlier install wrote keeps the old line, because a re-run never rewrites a `pre-commit` block that exists. A re-run without `--force` still copies the new configuration file. Delete that job from `lefthook.yml`: the gate row above now runs the guard. If a re-run finds the old line, it prints a note that says to delete the job, because this old form refuses every commit on such a host.

## The gate runner: flags and signals

`scripts/gates.sh` takes two flags. `--ci` writes no stamp and applies the CI skip list. `--no-stamp` runs every gate and writes nothing. The script refuses anything else and prints the usage line.

The `test` gate of the host runs in the background while the other gates run in series. The runner still prints its row at its own place. `--ci`, `GATES_SERIAL=1` and a plan with no `test` gate run every row in series. `GATES_BG_NICE` (0 to 19) sets the niceness of the background gate. The other rows run in the foreground, as before.

Before the first row, the runner waits until the 1-minute load average is below a threshold. A loaded machine turns timing-sensitive rows red for a reason that is not in the code. The default threshold is 4 times the logical CPU count. `GATES_MAX_LOAD=<number>` sets another threshold above 0, and `GATES_MAX_LOAD=off` turns the wait off. `GATES_LOAD_POLL_SECONDS` (default 30) sets the time between readings. While the runner waits, it prints one `WAITING` line per reading. The wait has no time limit. Ctrl-C ends it. `--ci` does not wait. The runner reads the load in the C locale, so a decimal comma does not stop the wait. If the runner cannot read the load average, it says so and does not wait. A bad value of either variable stops the run with exit 2 before any row. The wait is not a retry. If a row goes red at low load twice, diagnose it. Do not run it a third time.

The runner stops the background gate on every exit. It sends TERM, then KILL after 5 s. The exits are a failed row, INT, TERM, QUIT, HUP, and any other end except a KILL to the runner. The run then ends with 130 on INT and 143 on TERM. On HUP, it ends by the same signal. On QUIT, it ends by the same signal where bash lets a script die of it. The bash 3.2 of macOS does. The bash 5.3 on Ubuntu starts with QUIT ignored, so the run ends with 131 instead.

Ctrl-C at a terminal reaches the running row directly. The row finishes its own cleanup. The runner stops the background gate as soon as the row returns. Rows run under `sh -c`. Where `sh` is dash, as on Debian and Ubuntu, dash dies of that Ctrl-C itself. The run then ends by SIGINT, whether or not the row handled it. A signal that you send to the process of the runner alone takes effect after the current row returns.

Two bash notices are known. On Ctrl-\ while the background gate runs, bash 3.2 prints `Quit: 3` for the row that died of it. Bash 5 prints `Quit`. On macOS, bash rarely prints `child setpgid (<pid> to <pid>): Operation not permitted` at the launch of the gate. The job still leads its own process group.

## Requirements

You need a git repository with a `package.json`. The installer detects bun, pnpm, yarn and npm, and also biome, eslint, prettier, oxfmt, oxlint, typescript, vitest, playwright and lefthook. It derives the gate set from what it finds. The hooks do nothing until lefthook is installed. The installer says so and prints the one command. On pnpm, the note also carries the `pnpm-workspace.yaml` change that must come first (see the CI workflow above). Without it, the add exits 1 on pnpm 11.29.0 and 12.12.0.

## Running the tests

The installer needs Node 18 or later (`engines.node`). The `mirrors`, `test-clones` and `type-laundering` gates of the drift layer need Node `^20.19.0 || >=22.12.0`, the range of `oxc-parser`. The test suite needs Node 22.18 or later. Some tests load a `.ts` configuration file, and Node runs those without a flag only from 22.18. CI uses Node 22. On Node 20.20.2, the oldest Node version that was measured, a real run of `bin/repo-gates.js init --dry-run` worked and wrote nothing. No test ran on Node 18 itself.

Run `npm install`, then `npm test`. Installs in this repository run no scripts, because `.npmrc` sets `ignore-scripts=true`. The postinstall script of lefthook writes a hook into `core.hooksPath`, and a tool such as bd can own that path. The tests call the binaries directly. The full suite needs the devDependencies: lefthook, oxlint, typescript, vitest, biome, playwright, prettier and oxfmt. The tests that run a real hook, linter or drift guard find them in the own `node_modules` of repo-gates, through `test/lib/borrow.js`. Without the install, these tests skip with a reason that names what is missing and where the test looked.

If a `.strip-terms` file is present at the repository root, or `REPO_GATES_STRIP_TERMS` names one, the strip test reads it. The file holds one private term for each line. A tracked file or path must not name a term. Git ignores the file, and the owner keeps one locally.

`npm test` never runs a test that needs a real `bd`, with or without bd installed, so it covers the same tests on every machine. Those tests run `bd init` in scratch repositories and drive the installed gates against them. Each one skips with the reason `needs a real bd: npm run test:all runs it`. Each test file that has such tests prints one line that says how many it left out. A pull request is expected to pass `npm test`.

`npm run test:all` runs every test, the bd ones included. It needs `bd` on the PATH. The suite was measured against bd 1.3.4. To install bd, run `brew install beads`. The source is at https://github.com/gastownhall/beads. On a machine without bd, each bd test fails and does not skip. A full run therefore cannot go green on a machine that cannot run it. The script sets `REPO_GATES_TEST_BD=1`, which is why it needs a POSIX shell. Windows is not a target of this repository. Every test that needs bd takes its skip from `test/lib/bd.js`. If a test file decides the skip alone, `test/bd.test.js` fails.

This repository formats its own code with oxfmt. The configuration is in `.oxfmtrc.json`: tabs, single quotes, and lines up to 200 columns. `npm run format` rewrites the files. `npm run format:check` fails on a file that differs, and CI runs the check. Both need Node `^20.19.0 || >=22.12.0`, the range of oxfmt. The formatter of a host stays the choice of the host: the installer wires the own formatter of the host as a gate.

The configuration leaves out `*.md` (Markdown), `payload/`, `skills/`, `test/fixtures/`, `test/parity/fixtures/` and `package-lock.json`. The installer copies `payload/` into hosts, and the `scripts/repo-gates-files.json` of a host holds a hash of each payload file. A reformat there makes a re-run name each changed file as older than the payload. The fixtures are test input, byte for byte.

`.git-blame-ignore-revs` lists the commit that reformatted the tree. To make `git blame` skip it, run `git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## The /setup-gates skill

`skills/setup-gates/SKILL.md` is a skill that Claude Code and pi read. It drives this installer on a TypeScript repository on bun, pnpm, yarn or npm, chosen by lockfile. The repository need not be a web application. The skill refuses any other stack. "What is supported" above lists the hosts that it ran on.

The skill reads `init --plan-json` and shows one table. The table lists the tools detected, each layer inferred on or off with its evidence, and each missing package. The skill then asks one question: install the inferred plan, or choose each option. To choose, the owner answers one set of checkboxes, asked at once. The set holds the layers and every package that a layer can bring. A ticked package is `install`, and an unticked one is `skip`. The owner writes `self` in the free-text answer. A committed `.repo-gates.json` on the host answers the question ahead of time (see "`--plan-json`" above). The skill writes that file only at the request of the owner.

The skill runs seven steps and stops at the first step that fails. The steps are:

1. Preflight.
2. An `init --dry-run` plan that the owner approves once.
3. The install on a branch.
4. Tailoring.
5. Seeding the ratchets.
6. Proving each gate red, then green, in a throwaway clone.
7. A hand-off with a per-gate receipt.

The skill ships no script of its own. It reads the inversion recipes from `payload/MANIFEST.json` at run time. `test/skill.test.js` compares every flag, environment variable and path that the skill names with `bin/`, `lib/` and `payload/`.

The skill needs a git clone of this repository, not the npm package. Its first step runs `git` on the checkout to make sure that the payload is a committed one. The package ships `bin/`, `lib/` and `payload/` only. Clone the repository, then link the skill and do not copy it. Both tools then read the copy in the clone, and an edit needs no re-copy. `REPO_GATES` is the path of your clone:

```sh
git clone https://github.com/voiji/repo-gates.git "$REPO_GATES"
mkdir -p ~/.agents/skills ~/.claude/skills
ln -sfn "$REPO_GATES/skill/setup-gates" ~/.agents/skills/setup-gates   # pi reads this
ln -sfn ~/.agents/skills/setup-gates ~/.claude/skills/setup-gates      # Claude Code reads this
```

## Origin

The gate set was first built inside a private project, and it is published here. The payload is its own source of truth, and `payload/MANIFEST.json` is its inventory. Every "measured" number in a comment was measured on a real tool, on the version it names.

## License

MIT. See [`LICENSE`](../LICENSE).
