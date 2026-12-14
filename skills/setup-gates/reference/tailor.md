# Step 4 — tailor prose and setup lines

Work from the install log, `$(git rev-parse --git-dir)/repo-gates-install.log`, and
its `notes:` section. Every edit here is in the plan the owner approved in step 2.
A fact you cannot find in the repository stays a visible `<…>` placeholder and is
listed under `owed:` in the receipt. Never invent one.

## 1. The process section and the project's own facts

```sh
grep -n '@@' CLAUDE.md AGENTS.md
```

Expect no output. An `@@…@@` token is an installer bug: STOP and report the line.

Do not edit between `<!-- repo-gates:process -->` and `<!-- /repo-gates:process -->`.
The installer rewrites that span whole on every run where the payload differs, so an
edit there is silently lost. The digest leaves the project's own facts to the
project. Put them in a section right AFTER the closing marker, with neutral wording
and values taken from the repository:

```md
## This project

- What it is: <one sentence, from the README or package.json "description">.
- Dev server: `<run> dev`, port <the E2E_DEFAULT_PORT of step 2, or "not stated">.
- Review and lane reports: docs/reviews/ and docs/lanes/; the review-undone and
  lane-pending gates read them.
- Memory: facts go to `bd remember` / `bd recall`. No Claude Code MEMORY.md is placed
  for this repository.
```

Leave out the memory line when there is no board layer. Name no directory the repository
does not have: this template lists none for specs or plans (`ls docs` first; if
`docs/specs/` and `docs/plans/` already exist, add the line
`- Specs and plans: docs/specs/ and docs/plans/, beside the code they describe.`). The
tailor step creates no directory for it. Leave out the dev-server line
when there is no Playwright. The process section's "update memory" then means that
MEMORY.md index.

## 2. Report directories

```sh
mkdir -p docs/reviews docs/lanes && touch docs/reviews/.gitkeep docs/lanes/.gitkeep
test -f docs/PARKED.md && echo parked-present
```

`.gitkeep`, not a README. `check-review-undone.mjs` and `check-lane-pending.mjs`
judge every tracked `.md` under those directories. A README would turn their honest
`skip` into an `ok` over a file that is not a report. `parked-present` is expected
exactly when the board layer was installed. Do not create `docs/PARKED.md` without
it: no gate would read it.

## 3. The memory seed (ai layer only)

With the board layer, do not place the seed, and skip the rest of this section. bd's
block in `CLAUDE.md` says to use `bd remember` and not MEMORY.md files, and the
process section says that "update memory" means `bd remember`. A placed seed would
give the agent two instructions that disagree. The install note says the same:
`Memory seed NOT written, and not to be placed`.

Without the board layer:
The install note names the directory: `Memory seed NOT written: … in
<config>/projects/<slug>/memory/`. The `<config>` part is `CLAUDE_CONFIG_DIR` where it is set, else
`~/.claude`. Derive the same path and compare it with the note. If they differ, use the note's path.

```sh
MEM="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/$(git rev-parse --show-toplevel | sed 's/[^A-Za-z0-9]/-/g')/memory"; echo "$MEM"
test -e "$MEM/MEMORY.md" && echo "MEMORY.md exists: left as it is" || { mkdir -p "$MEM" && cp "$REPO_GATES_DIR/payload/memory/MEMORY.md" "$MEM/MEMORY.md" && echo placed; }
```

The seed is a pointer index and nothing else.

## 4. The edits the installer would not make

Act on each note that is present in the log. Notes that only inform (the hooks owner,
"No biome or eslint detected", the `formatters:` note that names the formatter left
out, the drift guard warning, the ratchet text) go into the receipt's `owed:` or limits. The `biome:` note and the `host files:` lines for biome and oxlint are not among them:
step 3 acted on them before the install commit, and they are not copied to `owed:`.

| note starts with | edit |
|---|---|
| `<file>: NOT edited (…). Add: …` under `host files:` | the file is the host's and the installer will not rewrite it (the rule in docs/REFERENCE.md): add the printed entry by hand, except `pnpm-workspace.yaml`: that is the owner's own pnpm setting, which this skill never edits (preflight stops on it, and the owner makes the change). For an oxlint config below the root (the line names its path), add the entries as printed: they are relative to that config's own directory, not to the root. For `tsconfig.json` and `exclude`, keep the entries there; an explicit `exclude` replaces TypeScript's defaults, so with none add `"node_modules"` (and `outDir` if set) too. For `tsconfig.json` and `compilerOptions.types`, set it in the file itself, as the line prints it. The line is `+= "node"`, or the whole list where the config extends another. A `types` of its own replaces the inherited one, so keep every name the line gives. Do this before the `<run> gates` below: TypeScript 6 loads no `@types` package unless `types` names it, and `type-check` is red until then. A line that says the config cannot be read: read the base config yourself and set the list from it. If you cannot tell what it holds, STOP and show the line. For `package.json`, a different `gates` script is the owner's: report it, do not use `--force` |
| `<config> already exists and does not load the anti-slop plugin` | merge the printed keys into that config. Then add `slop-check` to `NAMES` and `"<exec> oxlint"` to `CMDS` in `scripts/gates.sh`, after the last gate `NAMES` already holds that the host has (`biome-check` when biome is there, `prettier-check` or `oxfmt-check` likewise, `dedupe-check` too where `NAMES` has one: only bun and pnpm hosts do). Then add the pre-commit job the note prints, `slop:` (`run: <exec> oxlint`), to `lefthook.yml` under `commands:` of its `pre-commit` block, after the last job there; keep the host's own `oxlint:` job beside it (it lints the staged files with the host config and fixes them; `slop:` is check-only and reads the whole tree). The gate row and this job are one fact: add both or neither, and skip the job only where `lefthook.yml` is not used. The note prints the job at four spaces, the indent of a job under `commands:`, so paste it as printed. A re-run of init after the keys are merged adds the gate row itself and prints the job (`lefthook.yml lacks these jobs …`), but it never edits the `pre-commit` block |
| `.oxlintrc.json scopes four anti-slop rules to src/**` | change that override's `files` to where production code lives |
| `The temp-dirs gate FAILS until …` (vitest) | `tests/setup/temp-dirs.ts`, the three lines printed under this table, listed in `test.setupFiles` of the vitest config. With no vitest config, creating `vitest.config.ts` was part of the plan, or this line is owed |
| the same note, the playwright line, and `Playwright globalSetup: add the lease check yourself` | a globalSetup (below), named in `playwright.config`'s `globalSetup`. With no Playwright config, this is owed |
| `Dev-server port: …` | in `playwright.config`, write `const port = process.env.E2E_PORT \|\| DEFAULT_PORT;` (import `DEFAULT_PORT` from `scripts/app-identity.mjs`; `scripts/app-identity.d.mts` ships beside it, so `allowJs` is not needed) and take these four from it: `use.baseURL` (`http://localhost:${port}`), `webServer.port` (`Number(port)`, or `webServer.url`), `webServer.command` and `webServer.reuseExistingServer`. The command is the host's dev script with the port flag, as `<run> dev <sep>--port ${port} --strictPort` (`<run>` from the package manager table in step 1b; `<sep>` is `-- ` for npm and empty for the other three; a dev server that is not Vite takes its own port flag), which is the line the note prints. Playwright's `webServer` starts the dev server on every path and no script does, so a command that ignores the port makes a non-default `E2E_PORT` time out. `reuseExistingServer` is `false` unless the owner says otherwise (a server already on the port then stops the run and names the port); `true` also works. Fill `APP_MARKERS` there with strings the app's `/` response always contains |
| `Lanes need your test runner to read E2E_PORT` | the same config lines, the port in `webServer.command` included |
| `Add @types/node as a dev dependency: …` | step 1e stops on this before the install, so it should not appear here. If it does, STOP and name `@types/node` for the owner |
| `mirrors / test-clones / type-laundering were NOT installed: …` | nothing to edit. Record the three as `not installed: no oxc-parser 0.161.0` in the receipt |
| `mirrors / test-clones / type-laundering: kept from an earlier install …` | nothing to edit. Record the three as `kept, not refreshed: no oxc-parser 0.161.0` in the receipt |
| `prettier: every file installed …` or `oxfmt: every file installed …` | the same as the `biome:` note: run the command it prints, verbatim, on what the install wrote, before the install commit (it formats the files git lists as modified or untracked, so after that commit it has nothing to do). The `.prettierignore` lines it prints for bd's files are the owner's file to edit: put them there, and repo-gates writes none |
| `lefthook.yml already defines …` | merge the payload's block by hand, job by job; never replace the host's block |
| `lefthook.yml lacks these jobs …` | add each printed job, as printed, under that hook block's `commands:` |
| `scripts/gates.sh lacks …, and this run did NOT add …` or `… did NOT add its missing rows …` | add the named rows by hand: the command from `init --plan-json` `gates`, and for a held row its CI skip or background entry |
| `lefthook.yml has its own pre-merge-commit block, so review-undone is NOT in it` (or `docledger-step`) | add the two printed lines under that block's `commands:` |
| `The ci-skips gate is RED on this repo as installed` | settle each item it names: a gate row for the script, or its exemption entry with a reason |

The vitest setup file, already formatted (three lines, a blank line before the call, so
the host's fixer has nothing to rewrite; use the host's quote style if it is single):

```ts
import { afterAll } from "vitest";
import { dropTempDirs } from "../helpers/temp-dir";

afterAll(dropTempDirs);
```

A commit in step 4 may still be refused once by a fixer that rewrote a staged file, as
step 3 says: `git add` the same paths and commit again.

The Playwright globalSetup. The lease check comes first, before any server check;
the temp root comes next; the returned `drop` is the teardown:

```ts
// tests/e2e/global-setup.ts
import { assertLeaseHeldByThisRun } from './lease-check';
import { createE2eTempRoot } from './temp-dir';

export default function globalSetup() {
	assertLeaseHeldByThisRun();
	const { drop } = createE2eTempRoot();
	return drop;
}
```

The imports in both snippets have no file extension. A host whose tsconfig for the test
files sets `module` to `nodenext` refuses that at `type-check` with TS2835 ("Relative
import paths need explicit file extensions"). The Vite react-ts template is such a host:
its `tsconfig.node.json` is `nodenext`, and two runs of this skill on it got TS2835 three
times, once for each import. There, write the extension. Use `.ts`
(`"../helpers/temp-dir.ts"`) where that tsconfig sets `allowImportingTsExtensions`, as the
Vite template does. Otherwise use the extension that the TS2835 message names.

From then on a bare `playwright test` is refused unless it holds the lease, so run
the browser suite as `bash scripts/e2e-full.sh`, or one spec as
`bash scripts/e2e-lease.sh with <holder> -- <exec> playwright test <spec>`. Both start
the dev server through the config's `webServer`, on `E2E_PORT` when it is set.

Commit each group as `tailor: <what>`. Then run `<run> gates` once. A red here
belongs to step 4: fix it before seeding. One red is the exception: a ratchet whose
baseline is not seeded yet and that already finds something on the host. `breakpoints` is
the common case. On a host whose CSS or code already has a width media query, it is red
(`NEW BREAKPOINT  max-width: 1024px  (3 places)`) against the empty baseline that the
install ships. Do not fix that here. The step 5 seed records those places, and the row
is green after it. The run stops at its first red row, so the rows after `breakpoints`
are measured only by a later run (step 7 runs one). A `biome-check` (or `prettier-check`,
`oxfmt-check`) red on the host's OWN files that were never formatted (the walk of this
skill hit two) is the same formatting: run the `biome:` (or `prettier:`, `oxfmt:`) note's
command once more on those files, and commit them as `tailor: format host files`.
