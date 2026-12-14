# repo-gates

A pre-push hook that runs your whole test suite is slow, so people skip it with `--no-verify`. A fast hook checks too little, so CI finds the break ten minutes later. repo-gates gives a JS/TS repository one list of checks that you run before you push. The pre-push hook only makes sure that the list passed on the exact commit that you push, so the push takes milliseconds. CI runs the same list from the same file.

```text
$ npm run gates
  biome-check            ok       2s
  ci-skips               ok       0s
  hook-receipts          ok       0s
  temp-dirs              ok       0s
  type-check             ok       6s
  test                   ok      41s

$ git push
pre-push: gates stamped for 3f9c2a1e7b04 — ok.
```

A gate is one named check in the list. A stamp is the record that the list passed on one commit. The gate run writes no stamp for a dirty tree. The hook refuses a stamp for any commit other than `HEAD`.

## Install

Run this from the root of a git repository that has a `package.json`:

```sh
npx repo-gates init --dry-run   # print the plan, write nothing
npx repo-gates init
```

`bunx repo-gates init` works too. `init` reads your lockfile and your dependencies, and builds the gate list from what it finds: your linter, your formatter, `tsc`, your tests. It installs no package. If a gate needs a package that you do not have, it prints the exact install command.

On pnpm 11 and 12, adding lefthook fails with `ERR_PNPM_IGNORED_BUILDS`, and pnpm's message tells you to run `pnpm approve-builds`. Do not do that. Approving lefthook there writes `lefthook: true`, and lefthook's postinstall then writes a `lefthook.yml` stub and a hook into your repository. Instead, add these lines to `pnpm-workspace.yaml` and run `pnpm install` again:

```yaml
allowBuilds:
  lefthook: false
```

You can run `init` again at any time. It never overwrites a file that you already have, unless you pass `--force`. It tells you about every file that it skips.

To run the latest commit instead of the npm release:

```sh
npx --package=git+https://github.com/voiji/repo-gates.git repo-gates init
```

## What you get

A plain `init` installs the core:

- `scripts/gates.sh`, the gate list. You add a gate by adding a row there.
- A `pre-push` hook that checks the stamp, through [lefthook](https://github.com/evilmartians/lefthook).
- `pre-commit` fixers for your linter and formatter, and a `pre-merge-commit` hook. Git runs that hook, not `pre-commit`, on a clean `git merge`, so without it a merge lands unchecked.
- `.github/workflows/gates.yml`, which runs the same list in CI with `bash scripts/gates.sh --ci`.
- A few small gates that keep the list honest. If a `lint:*` or `check:*` script in `package.json` is not in the list, `ci-skips` fails. If a test calls `mkdtemp` itself instead of the helper that cleans up, `temp-dirs` fails.

Every gate came from a real failure. The header comment of each script says which one.

In an existing repository, some gates can be red on the first run. That is the point: each red row is a real problem that nothing caught before.

## More layers

Each layer is opt-in, and `init` never turns one on by itself. When your repository looks ready for a layer, `init` names its flag.

| flag | what it adds |
|---|---|
| `--with-lanes` | `scripts/lane.sh`, which makes a git worktree with its own `node_modules` and port, so agents and people can work in parallel. With Playwright, also e2e gates that catch a spec that silently stopped running. |
| `--with-drift` | Gates that catch comments and docs that name a file or symbol that no longer exists, and ratchets on cloned test doubles and `as unknown as` casts. |
| `--with-board` | A board of open work in [bd](https://github.com/gastownhall/beads), where every parked item names the condition that brings it back. Needs `bd` and a `.beads` folder. |
| `--with-ai` | A process section in `CLAUDE.md` and five Claude Code skills. Also a hook that blocks `git push` while a doc says that a check is still owed. |
| `--with-docledger` | A step in `LANES.md` that runs [docledger](https://github.com/voiji/docledger) on a lane before it merges, and a gate that refuses a lane that changes code without a record of that step. Needs `--with-lanes`. |

`--all` adds every layer that your repository can take, except docledger.

## Use it with Claude Code or pi

`skills/setup-gates/` is a skill that drives the whole install. It reads the plan, shows you one table and asks you one question. Then it installs on a branch and proves each gate red and green in a throwaway clone.

The skill runs the installer from a clone of this repository, so you need a clone in both of the methods below. The first method links the skill from that clone:

```sh
git clone https://github.com/voiji/repo-gates.git ~/repo-gates
mkdir -p ~/.agents/skills ~/.claude/skills
ln -sfn ~/repo-gates/skills/setup-gates ~/.agents/skills/setup-gates   # pi reads this
ln -sfn ~/.agents/skills/setup-gates ~/.claude/skills/setup-gates      # Claude Code reads this
```

The second method installs the skill with the [skills](https://skills.sh) CLI, then tells it where the clone is:

```sh
npx skills add voiji/repo-gates --skill setup-gates
export REPO_GATES_DIR=~/repo-gates
```

If `REPO_GATES_DIR` is not set, the skill asks you for the path of the clone. The installed skill must be the same version as the clone. If it is not, the skill stops, and you run `npx skills update setup-gates` or check out the matching commit in the clone.

Then type `/setup-gates` in your repository.

## Your files

repo-gates edits a file that you own, such as `package.json` or `tsconfig.json`, only under [the one rule for host files](docs/REFERENCE.md#the-one-rule-for-host-files).

To undo an install, revert the install commit and run `npx lefthook uninstall`.

## Limits

- The scripts need a POSIX shell. Windows is not a target.
- The setup skill ran end to end on real bun hosts, and once each on npm and pnpm. It never ran on a yarn host.
- On pnpm 11 and 12, the install of lefthook fails until `pnpm-workspace.yaml` sets `lefthook: false` under `allowBuilds:` (see [Install](#install)). That entry skips the build script of lefthook. `init` prints the lines to add.
- No test here runs the `gates.yml` workflow that `init` writes. Your first push is its first run.

The [reference](docs/REFERENCE.md) has every file, flag and edge case, and the full list of known issues.

## Develop

```sh
npm install
npm test           # needs Node 22.18 or later
npm run test:all   # also runs the tests that need a real bd
```

## License

MIT
