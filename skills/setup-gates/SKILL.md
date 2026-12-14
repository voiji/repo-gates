---
name: setup-gates
description: Use when setting up a TypeScript repository on bun, pnpm, yarn or npm with the repo-gates gate set (gates, hooks, ratchets, bd board, lanes, e2e stamp, AI process layer), or when re-checking such an install. Triggers on /setup-gates, or on asks like "set up gates in this repo", "install repo-gates here", "add the repo-gates checks to this project". Refuses a repository that is not TypeScript on one of those four package managers. Ran on a real host twice for bun, once each for npm and pnpm with host edits this skill did not name, and never for yarn. The skill body lists the limits that are still open.
---

# Set up a new project with repo-gates

repo-gates copies a generic, reviewed gate set into a host repository. This skill
is the judgment around it: it decides the flags, runs the installer, tailors the
prose, seeds the ratchets, and proves each gate can go red. It ships no script of
its own. Every file that lands in the host comes from the repo-gates checkout.

**Stop at the first failing step and report it**: which step, the exact command,
and its output. Do not skip ahead, and do not work around a failure.

The owner approves ONCE, at the end of step 2. Until then nothing is written to the
host. After it, run steps 3 to 7 without asking again unless a step fails. (The question of
step 2 chooses the mode; the approval is the owner's yes to everything step 2 then shows.)

## Never

- Never copy another project's data into the host: allowlists, baselines, board rows,
  reviews, lane reports, memory, CLAUDE.md text. Every shipped list starts empty.
- Never `git commit --no-verify`, `git push --no-verify`, `git -c core.hooksPath=…`,
  or anything else that switches hooks off, in the host checkout. The single
  exception is the hook-receipts plant inside the throwaway clone of step 6,
  because there the unhooked commit IS the defect under test.
- Never edit bd's hook shims (a `.beads/hooks/<hook>` file holding
  `BEGIN BEADS INTEGRATION`). Never run `lefthook install` where bd owns the
  hooks path: it renames bd's shims to `.old`, where they never run.
- Never overwrite an existing settings or config file. Never pass `--force` to
  `init`. Edits to `.claude/settings.json`, `lefthook.yml`, `tsconfig.json`, an
  oxlint, vitest or Playwright config are targeted, and listed in the plan.
- Never install into a repo that step 1 refuses. Never install a package without the owner's
  yes: a package is installed only after yes, for that package, and then by the `command` of
  its `missingPackages` row (and the row's `then.command` and `fix`, where it has them) and nothing else.
  A skipped package, and every package of inferred mode but `oxc-parser`, is named, not installed.
  The owner's "Install inferred plan" is the yes for an `oxc-parser` row the table shows as `install`.
- Never `git add -A`, merge, push, or open a pull request.
- Never write to any repository other than the host being set up. The repo-gates
  checkout is read, not written.

## Variables

Most agent shells do not keep variables between tool calls. Start every command
block with the `export` line from step 1, or write the absolute paths in. Replace
every `<…>` before running a line (a shell reads a bare `<x>` as a redirect).
`E2E_DEFAULT_PORT=5173` in the examples stands for the port step 2 chose. Drop
it when the project has no Playwright.

| name | set by | holds |
|---|---|---|
| `REPO_GATES_DIR` | step 1 | the repo-gates git clone (the npm package and a `npx skills add` copy have no installer with git history) |
| `HOME` | the login shell | used for the memory path |
| `R` | step 2 | the rehearsal clone, when `bd init` is planned |
| `LOG` | step 3 | the install log in the host's git directory |
| `MEM` | step 4 | the Claude Code memory directory of the host |
| `P` | step 6 | the throwaway clone |
| `BASE` | step 6 | the host HEAD the clone starts from |

## Package manager

The installer picks the host's package manager by lockfile (`PMS` in `lib/plan.js`),
and says which in `packageManager.name` of the plan (step 1b). Wherever this skill writes `<install>`, `<frozen>`, `<run>` or
`<exec>`, put the cell of the host's row below. `test/skill.test.js` checks this table
row by row against `PMS`, and `init --dry-run` prints the choice on its `manager` line.

| manager | lockfiles | `<install>` | `<frozen>` | `<run>` | `<exec>` |
|---|---|---|---|---|---|
| bun | bun.lock, bun.lockb | `bun install` | `bun install --frozen-lockfile` | `bun run` | `bunx` |
| pnpm | pnpm-lock.yaml | `pnpm install` | `pnpm install --frozen-lockfile` | `pnpm run` | `pnpm exec` |
| yarn | yarn.lock | `yarn install` | `yarn install --frozen-lockfile` | `yarn` | `yarn` |
| npm | package-lock.json | `npm install` | `npm ci` | `npm run` | `npx` |

## Step 1 — Preflight

Run every command from the host checkout's top level.

**1a. Locate repo-gates.** Use the path the owner gives. Otherwise
take `REPO_GATES_DIR` from the environment, else the repository this skill lives
in. A skill linked from a clone lives in that clone. So the default is the folder
two levels above this SKILL.md, with symlinks resolved. Say which path you used.
A skill installed with `npx skills add` is a copy outside any clone. Its default
folder has no installer, and the first command below fails.
The command takes the SKILL.md path you were given:

```sh
export REPO_GATES_DIR="${REPO_GATES_DIR:-$(cd "$(dirname "$(realpath <path of this SKILL.md>)")/../.." && pwd)}"
node "$REPO_GATES_DIR/bin/repo-gates.js" --help | head -1
git -C "$REPO_GATES_DIR" status --porcelain -- bin lib payload skills/setup-gates
git -C "$REPO_GATES_DIR" rev-parse --short HEAD
diff -r "$(dirname "$(realpath <path of this SKILL.md>)")" "$REPO_GATES_DIR/skills/setup-gates" && echo same-skill
```

Expect `repo-gates — one command to install this repo's shipping gates.`, no
status output, a sha (record it as the PREFLIGHT sha: a check, not what the install commit or the receipt
name; the installer prints that sha itself, step 3), and `same-skill`.

- A missing file: ask the owner where repo-gates is cloned
  (`git clone https://github.com/voiji/repo-gates.git`), and run the block again with that path.
- Status output: STOP. The payload to install is not a reviewed commit.
- A difference from `diff`: STOP. This skill is not the version of the installer it drives.
  The owner runs `npx skills update setup-gates`, or checks out the clone's commit that
  matches this skill.

**1b. The plan, and the stack.** Run the installer's `--plan-json` from the host checkout's top
level, with no layer flag. It writes nothing and prints the plan as one JSON object:

```sh
node "$REPO_GATES_DIR/bin/repo-gates.js" init --plan-json
```

Read the object. It is the one place this skill gets facts from: do not recompute a fact it
holds, and re-run the command when you need the object again. Three outcomes:

- **A crash is a STOP, not a refusal.** No JSON object on stdout, or an exit status other
  than 0 and 1: STOP and report the command, the exit status and stderr.
- **A `refusal` key** (exit 1, nothing written) ends the run. Show `refusal.message`, and the
  remedy of [reference/refusals.md](reference/refusals.md) for `refusal.code`. The installer
  now reports these refusals itself, so this skill does not check them again: not a git
  repository, no `package.json`, an unreadable `package.json`, a hooks owner it does not
  recognise, a `.claude/settings.json` it cannot merge, and a `.repo-gates.json` it cannot read.
  Apply a remedy only on a yes, then start again at step 1.
- **No `refusal`**: the plan is there. Check the stack from it, below.

**The stack** is a TypeScript repository on bun, pnpm, yarn or npm. It need not be a web
app: a repository without Playwright takes core plus the owner's picks (step 2). The installer
decides whether the stack is supported, so this skill combines no fact of the object by itself.
Read `stack.verdict` and print every line of `stack.reasons`:

- `supported`: go on. `packageManager.name` is the manager: use its row of the table above for every
  `<install>`, `<frozen>`, `<run>` and `<exec>` below. Unless it is bun, tell the owner now: this
  skill ran end to end on a real bun host twice, on one real npm host and one real pnpm host, and on no real yarn host. The npm and pnpm
  runs needed host edits the skill did not name. Most of the causes were fixed afterwards and were not run again on a real host. Two are still open: wording defects in the skill's tailor step, and `npx` resolving a different package on npm hosts. Treat a surprise there as a
  finding, not as a defect of the host.
- `refused`: REFUSED. The run ends, nothing is installed, not even part of it. Report the reasons.
- `stop`: the one reason is that the host has no lockfile yet. This is a STOP, not a refusal: the owner
  installs with the package manager the reason names, which creates the lockfile, and you start over. Do not
  guess a manager: the installer falls back to npm when there is no lockfile, and this skill does not.

**1c. A clean tree with history, in the main checkout.**

```sh
git status --porcelain --untracked-files=all
git rev-parse --verify -q HEAD
test "$(git rev-parse --git-dir)" = "$(git rev-parse --git-common-dir)" && echo main-checkout
```

Expect no status output, a sha, and `main-checkout`. Otherwise STOP and say which. One
status line is not a STOP: an untracked `lefthook.yml` that is lefthook's example stub.
npm, yarn 1 and bun let lefthook's postinstall write it when there is no `lefthook.yml`,
so it is not the owner's work. It is the stub when its first line is
exactly `# EXAMPLE USAGE:` and every line is blank or a comment. Do not commit or delete
it: leave it for `init`, which replaces it with its own file and says so in a note, and
record "lefthook.yml: lefthook's example stub, replaced by init" for the receipt. A
tracked stub shows no status; `init` replaces that one too. Any other status output is
still a STOP.

**1d. Who owns the git hooks.** Record both outputs for the receipt.

```sh
git config --show-scope --show-origin --get core.hooksPath
ls -a "$(git rev-parse --path-format=absolute --git-path hooks)"
```

- No output from the first: git's default directory. bd's shims there (`bd hooks
  install`) are chained, not refused, unless a shim has a line outside bd's section.
  Only the `#!` line, blanks and comments can sit outside it. A bd shim with other
  than one BEGIN and one END marker line is refused too. Any other file there named
  `pre-commit`, `pre-merge-commit`, `commit-msg` or `pre-push` will make `init`
  refuse (see "When init refuses"), except lefthook's own wrapper, which is
  accepted. A file that ends in `.sample` does not count.
- `.beads/hooks` of this checkout: bd owns it. lefthook will run behind bd's shims.
- Anything else (`.husky`, a custom directory, a global setting): `init` will refuse.
  STOP now with the refusal's remedy, rather than at step 2.

**1e. Tools.** The skill checks and names; the only package it ever installs is one the owner said yes to in step 2. Each check RUNS a
tool or reads the version it reports, with the output to expect and the layer or gate
a failure blocks: [reference/preflight.md](reference/preflight.md). Run each row that applies.

- A row applies to a tool the host declares, or to a tool that a layer in the plan needs. An undeclared tool that no layer
  in the plan needs is skipped: the agent does not stop for it. The "applies when" column of
  [reference/preflight.md](reference/preflight.md) gives, for each row, the key of the object that says so.
- A missing prerequisite that is a row of `missingPackages` (a package: `lefthook`, `@oxlint/plugins`,
  `vitest`, `oxc-parser`, `@types/node`, `@playwright/test`, `oxlint`, `oxfmt`, `docledger`) is not a STOP: it goes to the step 2 table as
  that row, and the owner answers it there (`install`, `skip` or `self`). Where `node_modules` lacks the
  package of a tool the host does declare, say so beside the row.
- A missing prerequisite that is not a row (`bd` where the board layer is wanted, a declared tool absent from
  `node_modules`, a tool that does not run) is a STOP at this step that names it for the owner. Do not carry it
  into step 3 to find it there. The owner adds it and you start over, or says to proceed with that layer
  or part skipped; the skip, with its reason, goes into the plan and the receipt.
- A host without `oxc-parser` 0.161.0 is not a STOP: the installer leaves mirrors, test-clones and
  type-laundering out, says why, and adds the `oxc-parser` row to `missingPackages` with the exact
  command. The owner answers that row in the step 2 table. TypeScript 7 is no reason to leave them out.

## Step 2 — Plan

The plan is the object of step 1b. The installer infers it from the repository
(`inferred`), and the owner either takes it or picks each option. Nothing here is decided by
this skill: it shows the object, asks one question, and writes the answer down.

**The offer object.** A layer can add a missing package: `drift` adds `vitest` where vitest is
absent, and only with `--with-drift`. Take the plan once more with each layer that can bring a package
turned on. Then the question can offer every package beside the layers:

```sh
node "$REPO_GATES_DIR/bin/repo-gates.js" init --with-lanes --with-drift --with-docledger --plan-json
```

`docledger` adds the `docledger` package, and it needs `lanes`, which is in the command too.
The `board` and `ai` layers bring no package, so their flags are not in that command. Each one adds a refusal
that the step 1b run does not have. If this run prints a `refusal`, STOP and report it, as for step 1b. Each row of this object's `missingPackages[]` names, in `layers`, the layers that bring it
(an empty list: core, always offered). The table and the question take the missing packages from this
object, and so do the inferred package answers (`inferred.packages[]`). They take the layers and their evidence
from the step 1b object.

**The table.** Show the owner one table, from the objects, before the question:

- the tools detected: the true names of `detected`;
- each layer, `lanes`, `board`, `ai`, `drift` and `docledger`: inferred on or off
  (`inferred.<name>.on`) and the evidence that decided it
  (`inferred.<name>.evidence`: a file, a dependency, or the missing fact). Core is always
  on. A layer on disk is on, and a re-run keeps it. A layer with `layers.<name>.removable` false is on
  disk, and the installer never removes one, so mark it "kept";
- each missing package (`missingPackages[]` of the offer object): its `id`, the `part` it brings back,
  the layers that bring it (`layers`, or "core"), and its `command`. Show what comes back with it:
  `leaves`, or `files`, and `needs` where the row has it. Show the answer inferred mode gives it
  (`inferred.packages[].answer`). A row of the Playwright kind
  has a `then.command` that downloads browsers; say its `then.note` and its `needs`. A row that has
  a `line` (the lefthook row): print that line, word for word, beside the row. It is the row's, in
  inferred mode too, where the answer is `skip`. The `oxc-parser` row is `install` in inferred mode
  when the drift layer is inferred on: say so beside it, with its `evidence`. A row with a `fix` (oxlint, oxfmt: offered where the host
  has no linter, or no formatter and no eslint): say that step 3 runs that command over the whole tree, in a
  commit of its own, right after the package. A row with `after` and a `command` of null (`@oxlint/plugins`):
  say that step 3 installs it after the package that `after` names. It takes the exact version of that package.
- `hostChoices`, when the host has a `.repo-gates.json`: the answers it holds are the owner's
  already, each layer and package it names is marked "from `.repo-gates.json`", and
  `hostChoices.unused` lists the answers no row reads, and `hostChoices.unusedWhy` gives the reason for
  each, in one line. Show that line beside the answer. An answer for `typescript` is from an older
  repo-gates, whose drift row was `typescript`: it does not answer the `oxc-parser` row.
- the `docledger` layer, with what it needs on the machine. It adds one section to `LANES.md`, "Last step
  of a lane: docledger": before a lane's branch merges, the lane reviews the docs and comments that it
  changed with docledger. Its `docledger-step` gate row and merge hook refuse a lane that changes code
  without a `docledger: reviewed <sha>` line in its lane report. That checks that the step was recorded,
  not that the review ran.
  The section lives in `LANES.md`, so the layer needs the `lanes` layer: without it, the installer leaves
  docledger out, and `inferred.docledger.evidence` says why. The step follows the skill file of the
  `docledger` package, so any agent can run it: the agent, or a subagent it starts, is the reviewer.
  The package is a row of the table (`docledger (docledger)`), and the machine needs Bun 1.4.4 or later
  for its checker (reference/preflight.md). Each run of the step is a model run of that agent.
  The installer never infers it on (owner ruling 2026-12-06). It is on only in three cases: the owner picks it,
  `.repo-gates.json` says `on`, or it is on disk already.

**The question.** Ask one question, with two answers: "Install inferred plan" or "Choose each
option". In Claude Code, ask it with the AskUserQuestion tool. Elsewhere, ask the same question in
plain text and wait for the answer.

- **Install inferred plan.** The layer flags are `inferred.flags`, exactly. Inferred mode installs one package, `oxc-parser`
  (owner ruling 2026-12-06). It does so only when two things hold. First, the drift layer is on. Second, the
  host's Node is not below the parser's range. The Node that counts is the host's pin, else the installer's
  Node, and a pin the installer cannot judge counts as in range. Then `inferred.packages[].answer` is
  `install`. Without the parser, the drift layer leaves out three of its gates. Every
  other missing package in it is `skip` (skip part), so the part it brings back stays out, and the table says so.
  A `.repo-gates.json` answer is used as it stands, so the host can still decline `oxc-parser` there.
- **Choose each option.** Picked mode is one set of checkboxes, asked at once: in Claude Code, ONE
  AskUserQuestion call that holds every question below, each with `multiSelect` true. Elsewhere, one
  plain-text checklist with the same groups, and wait for the answer.
  1. The layers `lanes`, `board`, `ai`, `drift` and `docledger`. Write "(inferred on)" or "(inferred off)" in each label, because
     a checkbox cannot start ticked. A layer with `layers.<name>.removable` false is on disk. The installer never
     removes one, so the table shows it as kept, and the question does not offer it. A question holds four
     options at most, and the layers are five. So ask `docledger` as a question of its own, and the other
     layers as one question.
  2. The missing packages of the offer object, in its order, in groups of at most four, one question per group.
     The label of an option is the `id`, followed by the layers in brackets where `layers` is not empty
     ("vitest (drift)"). The description is the `part`, what comes back with it, and the `command`, or
     "after <after>" for a row with `after`.

  An AskUserQuestion question needs two to four options. A group, or the layer question, with only one
  option: ask it as a question that is not multi-select, with the two answers "Install <id>" (or "On") and
  "Skip <id>" (or "Off"). A layer question with no option left: leave it out. One call holds four questions at
  most, and the layer questions count among them. Ask the package groups that do not fit in a second call.

  A ticked package is `install`, an unticked one is `skip` (skip part: the part it brings back stays out). The
  owner can write "I will do it myself" for a package in the free-text answer: that is `self`. A ticked package
  stays `skip` in two cases, and the receipt's evidence says why:
  - its `layers` is not empty and none of those layers is on: "its layer is off".
  - it has an `after`, and the package that `after` names is not `install`: "needs <after>".

  The layer flags start from `inferred.flags`. A layer left as inferred takes its flag from `inferred.flags`, so a kept
  board with no `bd` gets no `--with-board`. A layer the owner ticked on that `inferred.flags` lacks gets its
  `layers.<name>.flag`. A layer the owner unticked loses its flag. Keep the object's order. No plan is taken
  between the layer answer and the package answer: the offer object holds every package already.

A package is installed only after yes for that package: the skill runs the row's `command`,
and its `then.command` and `fix` where the row has them, as step 3 says. A row with `before` (the pnpm
workspace entry that has to come first) is the owner's edit: ask the owner to make it, or take `self`.
A package the owner adds changes what the repository holds, so after it step 3 takes a fresh
plan before it installs anything. Without Playwright, the `lanes` layer
installs without the e2e parts the row names: say so in the table, whatever the answer.

**Flags and environment.** The layer flags are the ones the answer gives. `--no-ai` is still accepted and
changes nothing. `--doc <path>` is only for a project whose agent instructions live elsewhere
than `CLAUDE.md`/`AGENTS.md`. On a re-run a layer already on disk is kept without its flag (the
installer prints `<layer>: kept, found <file>`); the flags of the answer are passed anyway, so
the command reads the same on both runs. Step 2 also decides:

- **Environment.** Three variables:
  - `E2E_DEFAULT_PORT=<port>`. If `lanes` is on and `detected.playwright` is true, set it. The
    port is the dev server's port as `playwright.config` (`webServer.port`, `baseURL`) or the
    dev script states it. If nothing states it, ask. Never guess.
  - `HOOK_RECEIPTS_CUTOFF`. Leave it UNSET. The installer then derives the cutoff as the
    install commit, which is the intended cutoff. A sha given at init must already exist.
  - `PUBLISHED_REF`. Run `git symbolic-ref --short refs/remotes/origin/HEAD`. If it prints the
    published branch, leave the variable unset. If it fails (no origin yet) and the project
    will publish to `origin/main`, the installer's default, leave it unset too. Otherwise set
    it, for example `PUBLISHED_REF=origin/trunk`.
- **The branch.** The install branch is `setup/repo-gates`. Check that the name is free:
  `git show-ref --verify --quiet refs/heads/setup/repo-gates && echo taken`. If it prints `taken`, the branch
  exists: pick another name (`setup/repo-gates-2`, then `-3`, and so on, the first that is free). Show the owner
  the name with the plan, for approval. Step 3 and step 7 write `<branch>` where the name goes.
- **bd init**, when the board layer is wanted and there is no `.beads`. It runs on the
  install branch, before `init`, as `bd init --prefix <prefix> --non-interactive`,
  with the prefix the owner picks. bd 1.3.4 was measured to set `core.hooksPath` to
  `.beads/hooks` with its shims. It also writes `.beads/`, `.claude/settings.json`
  (a SessionStart `bd prime` hook), `CLAUDE.md` and `AGENTS.md` with a beads block
  ("use `bd remember` … do NOT use MEMORY.md files"), agent files under `.agents/`,
  `.codex/` and `.cursor/`, and a `.gitignore` edit, and it commits them itself.
  `init` then merges into that settings file and appends to that `CLAUDE.md`.
- **Edits steps 3 and 4 will make** (from the dry run's `host files:` and `notes:`; see
  [reference/tailor.md](reference/tailor.md)): each `NOT edited` line under `host files:`
  (the installer edits a host file only under the one rule in docs/REFERENCE.md, and prints the
  exact entry for the ones it leaves), and the rest.

**The dry run.** The command carries the layer flags of the answer, and `--with-board` exactly when
the board layer is on. Run it in place, with the board layer's `.beads` directory already in the
host (and `bd` on PATH), or without the board layer:

```sh
E2E_DEFAULT_PORT=5173 node "$REPO_GATES_DIR/bin/repo-gates.js" init <layer flags> --dry-run
```

With a planned `bd init` (the board layer, no `.beads` yet), rehearse in a throwaway clone so the dry run shows the
board layer and bd's hooks path. Never rehearse in the host:

```sh
R="$(mktemp -d)/rehearse" && git clone -q --no-local "$(git rev-parse --show-toplevel)" "$R" && git -C "$R" remote remove origin
cd "$R" && bd init --prefix <prefix> --non-interactive > /dev/null && E2E_DEFAULT_PORT=5173 node "$REPO_GATES_DIR/bin/repo-gates.js" init <layer flags> --dry-run
```

Expect exit 0 and a first line `repo-gates (dry run — nothing written)`, then a
`source: repo-gates <sha>` line (the checkout the payload is copied from), then `repo`, `manager`,
`hooks`, the gate set, `wrote:`, `skipped:` and `notes:`. Exit 1 is a refusal (see
below). In a rehearsal the repo path, the memory path and the published ref default
are the clone's, and the clone has no `node_modules`, so a decision the installer
derives from an installed package (the `oxc-parser` version, which gates it installs)
is taken from the declared range there and can differ from the install; say so. Then `rm -rf "$R"`.
The dry run is of the host as it is now: a part a package the owner said yes to brings back shows as
left out in it, and step 3 compares the install with a fresh dry run taken after that package.

Show the owner: the table, the answer, each command (the branch name, `bd init`, each package command and `fix`, `init` with its
environment), the whole dry-run output, every skipped layer or part with its reason, and the edits of
steps 3 and 4. Ask once. No approval: STOP, having written nothing.

**`.repo-gates.json`.** The skill writes it only when the owner asks, from the answers given (each layer
`on` or `off`, each missing package `install`, `skip` or `self`), and never otherwise. Name it among the
edits you show for approval: nothing is written before the approval, so step 3 writes it, and commits it before the
install. A plain `init` never reads it: the flags stay the one input that writes.

## Step 3 — Install

```sh
git switch -c <branch>                               # the name step 2 chose and the owner approved
bd init --prefix <prefix> --non-interactive          # only if approved in step 2
git status --porcelain --untracked-files=all         # bd left files uncommitted? commit them as their own commit
```

Then, if the owner asked for a `.repo-gates.json` (step 2), write it from the answers given and commit it
as its own commit (`chore: .repo-gates.json`). It is written here, after the approval, and committed
before the install, so the tree stays clean for the `comm` check below and for the next run's 1c.

Then install each package the owner answered `install`, one at a time, in the order of the offer object.
In inferred mode, that is each package whose `inferred.packages[].answer` is `install`.
Use exactly the `command` of its `missingPackages` row, then its `then.command` where the row has one (the browser
download of Playwright), and nothing else. A package no one said yes to is not installed. A row with `after` has no
command in the offer object. When the package that `after` names is in, take the plan again with the same layer
flags and `--plan-json`. Run the `command` of the row with the same `id` there: it holds the exact version.

Do these in order after each package install:

1. The dedupe check. If the host has a `dedupe-check` row of `gates` (only hosts on bun or pnpm do), run that
   row's `cmd`. A package can leave the lockfile open to a dedupe, and the gate is red then. If the `cmd` exits
   non-zero, run the same `cmd` without its check option. That rewrites the lockfile. Then run the `cmd` again
   and expect exit 0.
2. The package commit. Each package goes into its own commit (`git add -- <the package file and the lockfile>`,
   then `chore: add <packages>`). Either way, commit the lockfile with the package, whether or not the dedupe
   changed it.
3. The fix pass. A row with a `fix` gets it right after its package commit, every time (owner ruling 2026-12-06).
   A tree that the new linter or formatter never checked turns its gate red at the install commit without it.
   Run the row's `fix` over the whole tree. If it changed files, commit them as their own commit (`style: <fix>`).
4. The gate check, for a row with a `fix`. Take a fresh `--plan-json` and run the `cmd` of the gate row the
   package brings in (`oxlint-check`, `oxfmt-check`). If it exits non-zero, show its output to the owner.
   `oxlint --fix` makes safe fixes only, so a tree that was never linted often keeps some findings. With the
   owner's yes, fix them and add them to the `style:` commit. Without it, STOP. This check runs with the config
   of that moment. The anti-slop rules come with `init`, and a finding of theirs in a host file is handled at
   the install commit, as below.

Then, still for that one package and before the next, take a fresh dry run with the same flags. Compare it
with the dry run before it: the approved one for the first package, and the fresh one of the package before
for each later package. The differences allowed are those of the part the row names, and they are:

- What the `part` brings in: its files under `wrote:`, its gate row, its `host files:`
  lines and notes. A `NOT edited` line among them is an edit for step 3 or 4 as usual.
- The note that said the package was missing.
- What the row's `leaves` names. The `vitest` row names the `temp-dirs` gate, its script and the unit-test
  helper, which come with vitest. The `oxc-parser` row names the parser gates, which come with their scripts,
  `scripts/lib/ts-decls.mjs` and their allowlists.

Anything else: STOP and show it. Show the owner the differences, and put them in the receipt's `owed:` where
they are notes. The fresh dry run of the last package is the one the install below must equal.

Then the install command the approved dry run showed, flag for flag, with the layer flags of the owner's answer:

```sh
E2E_DEFAULT_PORT=5173 node "$REPO_GATES_DIR/bin/repo-gates.js" init <layer flags> > "$(git rev-parse --git-dir)/repo-gates-install.log" 2>&1; echo "exit $?"; cat "$(git rev-parse --git-dir)/repo-gates-install.log"
```

Expect `exit 0`. The gate set and the `wrote:` list must equal the approved dry
run, the repo path and the `source:` line aside. Any other difference: STOP and show it.

**Which repo-gates the files came from.** The installer, not this skill, knows: it copies the
payload from the checkout it runs in, at the moment it copies, and prints one `source:` line near
the top of the log. The checkout can move between preflight and here (a real host: the receipt said
`f672267`, the files were from `4f5328a`, eight commits apart), so the install commit and the
receipt take the sha from this line, never from step 1:

```sh
LOG="$(git rev-parse --git-dir)/repo-gates-install.log"
grep '^source: ' "$LOG"
```

Read it by shape, and record the `<sha>` (or `<version>`) it names as the SOURCE sha:

- `source: repo-gates <sha>`: the payload is that commit. If it differs from the preflight sha, the
  checkout moved after step 1, and step 1's check never saw this commit: STOP and say both shas.
- `source: repo-gates <sha> + <n> uncommitted changes in bin, lib, payload`: the payload is not a reviewed
  commit. STOP, as step 1 does, and tell the owner which files (`git -C "$REPO_GATES_DIR" status --porcelain -- bin lib payload`).
- `source: repo-gates <version> (no git checkout)`: an npm package or a copy; there is no sha. Use the
  version wherever a sha is asked for below, and say "version" in the receipt.
- `source: repo-gates <version> (no sha: <why>)` or `(changes unknown: <why>)`: git failed. STOP and show the line:
  the install ran, but nothing says which commit it came from.

**Format what was written, before anything is staged.** If the notes carry no `biome:` entry,
the host has no biome: skip this part. Otherwise:

1. Run the command the `biome:` note printed, verbatim, before any other change. It formats
   exactly what the install wrote or changed. Installed files are host-owned copies in the
   payload's style. They need not be byte-identical to the payload, and the host's formatter
   can rewrite them.
2. Read the `host files:` line for the biome config. It has one of two forms:
   - `biome.json: added` means there is nothing to do. The installer put `!.beads` and the
     other bd-written paths (the ones that exist), and the plugin's folder form
     `!tools/oxlint/anti-slop`, in `files.includes` after the host's own patterns.
     biome 2.2 and later take that form clean (2.5.12 and 2.6.8 were run). They warn
     `useBiomeIgnoreFolder` on `!tools/oxlint/anti-slop/**`, which the pre-commit fixer then rewrites.
   - `NOT edited (…). Add: …` means the file is `biome.jsonc`, or has `extends`, or has a list
     that does not start with a positive pattern. Add the printed entries to `files.includes`
     by hand, after the host's own patterns, in the same edit.

Both the reformatting and the config edit go into the install commit.

**Keep the installed files out of the host's own oxlint config, before anything is
staged.** If the host has no oxlint config of its own, or that config holds the entries
already, skip this part.

That config lints the installed copies with its own rules, which they were not written for.
The pre-commit `slop` job and the `slop-check` gate run oxlint over the whole tree. The two
are on together: where init withheld `slop-check` because the host config did not load the
plugin, it withheld the `slop` job too, and step 4 adds both.

Read the config's `host files:` line. It has one of two forms:

- `<config>: added` means the installer inserted the `ignorePatterns` entries into a
  strict-JSON `.oxlintrc.json`. There is nothing to do.
- `NOT edited (…). Add: …` means the config is JSONC or code. Add the strings the line prints
  to the `ignorePatterns` array of that config, verbatim, after the host's own entries (in the
  exported object for `oxlint.config.ts` and the other JS and TS kinds). Do not widen the
  strings to a glob such as `scripts/**`: the host's own files there would stop being linted.

The edit goes into the install commit, with the other config edit.

Commit exactly what the installer wrote. Every path that `git status` lists must be
in `wrote:` (drop the ` (…)` annotation) or a `<file>: added` line under `host files:`. One
exception, host files the skill edited by hand from a `NOT edited` line just above: the biome
config and the oxlint config. The `comm` line prints only the differences. Anything it prints
other than those: STOP.

```sh
LOG="$(git rev-parse --git-dir)/repo-gates-install.log"
comm -3 <(git status --porcelain --untracked-files=all | cut -c4- | sort) <({ grep '^    + ' "$LOG" | sed 's/^    + //; s/ (.*//'; grep -E '^    [^ ]+: added ' "$LOG" | sed 's/^    //; s/: added .*//'; } | sort)
git status --porcelain --untracked-files=all | cut -c4- | xargs git add --
git commit -m "chore: install repo-gates <source sha from the log's source: line> (<the install command's layer flags>)"
git log -1 --format=%B
```

With the drift layer on, run the drift guard by hand first, with the command its note prints
(`<exec> vitest run --config tests/drift-referents.vitest.config.ts`). It is a gate row, not a
pre-commit job, so the commit does not run it. A dead name in one of the host's own files is a
finding of the kind below: fix it in this commit.

The commit runs the host's hooks: lefthook's pre-commit (the biome fixer, oxlint), through bd's shims where bd owns the path. Never bypass a red hook. On a host where bd owns the hooks path, lefthook prints a box
on every commit (`core.hooksPath is set locally to … Skipping hook sync`): that is not
an error, the hooks run through bd's shims.

- A hook that only REWRITES staged installer files (biome's fixer) is formatting, not
  a defect. If the commit stopped after it rewrote files, `git add` the same paths and
  commit again.
- A finding in one of the host's own files: show it, fix it in this commit, commit
  again.
- A lint ERROR (not a format change) in a file the installer wrote, once the oxlint
  config holds the note's entries and the owner has not edited or reformatted the file, or
  a crash of an installed hook job: STOP. That is a repo-gates defect. Report it for a fix
  in repo-gates, and do not patch the host's copy.

Expect a `Hook-Receipt:` trailer in the message. `Can't find lefthook in PATH: the
<hook> jobs did not run` (stderr, exit 0, so the commit goes through unchecked) means
lefthook is not installed, which 1e should have caught: STOP.

## Step 4 — Tailor prose and setup lines

Follow [reference/tailor.md](reference/tailor.md). In short:

1. Leave the text between `<!-- repo-gates:process -->` and
   `<!-- /repo-gates:process -->` alone: a re-run of `init` replaces it whole. The
   project's own facts go in a `## This project` section AFTER the closing marker.
2. `docs/reviews/.gitkeep` and `docs/lanes/.gitkeep`. `docs/PARKED.md` comes with
   the board layer and is not created without it.
3. The memory seed: an index only, placed where the install note says. With the board
   layer it is not placed: facts go to `bd remember`.
4. Each edit the installer printed as a note because it would not make it itself.

Commit as `tailor: <what>`. No other project's work record is copied, ever.

## Step 5 — Seed the ratchets

Seed on the committed install, never on a dirty tree. List the ratchets from what
was installed, not from a list in this skill:

```sh
for f in $(grep -oE '"node scripts/[^" ]+\.mjs"' scripts/gates.sh | tr -d '"' | cut -d' ' -f2); do grep -q -- '--raise-baseline' "$f" && echo "$f"; done
```

For each, one at a time. Each `--write` refuses a dirty tree, so commit between:

```sh
node scripts/check-breakpoints.mjs --write --raise-baseline
git status --porcelain
git add -- scripts/breakpoint-baseline.json && git commit -m "seed scripts/breakpoint-baseline.json: initial seed at install"
```

Where the reason goes, and what each ratchet needs before it can be seeded:
[reference/seed.md](reference/seed.md). A precondition that cannot be met here is
`not seeded: <what is missing>`, not a failure of the step. In the loop, `check-red-arms.mjs
--write` with no record yet exits 1 and prints `check-red-arms FAILED.`: read that as
`not seeded: no red arm recorded`, not as red (reference/seed.md). Then run `node scripts/check-baseline-commits.mjs` and expect
exit 0.

## Step 6 — Prove by inversion

Follow [reference/prove.md](reference/prove.md). It covers a throwaway CLONE (never
the host, never a linked worktree), the recipes read at run time from
`$REPO_GATES_DIR/payload/MANIFEST.json`, plant, red WITH the row's `expectRed`
text, remove, green. A gate with no recipe, a skipped layer, or a recipe this
machine cannot run is `installed, unproven: <reason>`, never passing.

## Step 7 — Hand off

With the docledger layer, the install branch is a lane to the `docledger-step` gate, which is red
until the branch records the step. First do the last step of `LANES.md` on the branch: a fresh
reader reviews the branch diff with docledger. Then write the lane report under `docs/lanes/` with
its `docledger: reviewed <sha>` line and commit it. A finding goes into the report for the owner.
Do not fix text inside the process markers, because the next run replaces it.

```sh
<run> gates 2>&1 | tee "$(git rev-parse --git-dir)/repo-gates-gates.log"
cat "$(git rev-parse --git-dir)/gates-ok"
bash scripts/check-gates.sh
```

Expect a last line `gates passed in <n>s — stamped <sha>. Push away.`, possibly
after a `gates SKIPPED (no input on this machine): …` line. Expect the stamp file's
first line to be `git rev-parse HEAD`, and `pre-push: gates stamped for <sha> — ok.`
`gates FAILED at '<gate>'` is a STOP: report the gate and its last 25 lines.

Write the receipt to `$(git rev-parse --git-dir)/repo-gates-receipt.md` and print it. The `choices` lines are
what a re-run reads ([reference/rerun.md](reference/rerun.md)): `how` is `inferred` for an answer the owner took from the
inferred plan and `picked` for one chosen in picked mode. The answer is the owner's: a removable layer the owner took out is `off`
in the line. Step 7 never writes `off` for a kept layer (`layers.<name>.removable` false): it is `on`, `inferred`, with its marker file. Take each layer's `evidence` from a fresh
`init --plan-json` run now, after the install: a layer the install put on disk then names its marker file,
which is what a re-run will see. A package's `evidence` is the one of the object while its row is still there, and
`still missing: <command>` for a picked `skip` or `self`; a package installed in step 3 is
`installed: <command>`, with `; fixed: <fix>` after it where the fix pass changed files. A ticked package that
stayed `skip` has the reason step 2 gives (`its layer is off`, `needs <after>`):

```
repo-gates <source sha, from the install log's source: line> -> <host> @ <HEAD sha>, branch <branch>, commits <first>..<last>
source: <the log's source: line, verbatim>; preflight sha <sha> (the same: a difference stopped the install in step 3)
preflight: <package manager> <lock>, typescript <v>, oxc-parser <v | none> (mirrors, test-clones, type-laundering: installed | kept, not refreshed | not installed, no oxc-parser 0.161.0); hooks owner <…>; tools missing: <none | list>
layers: core <installed>; board <installed | skipped: reason>; lanes-e2e <…>; ai <…>
choices: <inferred plan | picked>; every layer and every missing package, one line each
  layer <name>  <on | off>  <inferred | picked>  evidence: <inferred.<name>.evidence of the fresh plan>
  package <id>  <install | skip | self>  <inferred | picked>  evidence: <inferred.packages[].evidence | still missing: <command> | installed: <command>[; fixed: <fix>] | its layer is off | needs <after>>
gates: <N> rows, <n ok>, <n skip>, stamp <sha>   (every row, as printed)
seeds: <file>: seeded at <sha> | not seeded: <reason>   (one line each)
<gate>  <installed path>  red-seen, green-seen | installed, unproven: <reason>   (one line per gate)
host gates (not repo-gates', not proven here): <dedupe-check, type-check, test, …>
owed: <every package answered `skip` or `self` with the part it leaves out, every placeholder left, every note not acted on, every limit below that applies; on a host that is not bun, that a real host ran this skill end to end twice on bun, once on npm and once on pnpm (most causes were fixed afterwards and not re-run on a real host; two are still open: wording defects in the tailor step, and npx resolving a different package on npm hosts), and never on yarn>
```

Leave the branch for the owner to merge locally (`git merge --no-ff`).

## When init refuses

`init` exits 1 and writes nothing. Each refusal message and its remedy are in
[reference/refusals.md](reference/refusals.md). Show the owner the message and the
remedy, apply the remedy only on a yes, then start again at step 1.

## Running it a second time

Every step is safe to repeat, and a repeat installs nothing that is already
there: [reference/rerun.md](reference/rerun.md) says what each step does the
second time, and why a newer payload is an upgrade, not a re-run.

## Honest limits

- A real bun host ran the skill end to end twice. npm 11.19.1 and pnpm 12.12.0 each ran once end to
  end on a real host. Each needed host edits that the skill did not name. Most of the causes were fixed
  afterwards and were not run again on a real host. Two are still open: wording defects in the skill's
  tailor step, and `npx` resolving a different package on npm hosts. No real yarn host has run the skill. The yarn
  path is read from the installer's own table.
- `.github/workflows/gates.yml` has not been run on GitHub by any repo-gates test.
  The host's first push is its first run.
- Several gates read `skip` until seeded or given input: `e2e-freshness` (a sweep),
  `red-arms` (a red arm), `review-undone` and `lane-pending` (a report),
  `breakpoints`, `test-clones`, `type-laundering` (something to hold),
  `baseline-commits` (a seeded baseline), `hook-receipts` (a commit after the
  cutoff). A skip measured nothing. The receipt says so.
- Where bd owns the hooks path, bd's shims run nothing when `bd` is not on PATH: no
  pre-commit, no Hook-Receipt, and no pre-push stamp check, so such a push goes
  through. CI catches the commit, and so does the hook-receipts gate where the
  install has it.
- `board-sync` and `e2e-freshness` are CI skips, by name and with a reason, in
  `scripts/gates.sh`.
- The pre-merge-commit hook runs the host's own lint and format checks (biome, eslint, oxlint, prettier, oxfmt: whichever the repo has). It also runs review-undone with the board layer, and docledger-step with the docledger layer. A host with none of those linters or formatters gets no lint or format check at merge. Step 2 offers it `oxlint` and `oxfmt` for that.
- Gates whose manifest row is `unproven`, and the host's own gates, have no inversion
  here. They are reported as such.
