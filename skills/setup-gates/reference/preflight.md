# Step 1e — tools: fitness, not existence

Run from the host's top level. The skill checks and names; the only package it installs is one the owner
said yes to in step 2. A tool that is in `package.json` but not in `node_modules` is missing (the install
is the owner's). A package that is a row of `missingPackages` goes to the step 2 table, not to a STOP here. A file that exists is not a tool that works, so every check below
RUNS the tool or reads the version it reports, and a bare `ls` is not a check. A row applies to a tool the host declares, or to a tool that a layer in the plan needs: the last column gives the key of the object (`--plan-json`) that says so. A row whose key is false is skipped, and the agent does not stop for it.

| command | expected output | a failure blocks | applies when |
|---|---|---|---|
| `bd --version` | `bd version <v>` | board layer: nothing of it installs, no `bd init` | `inferred.board.on`, or the owner picks the board layer |
| `bun --version` | `1.4.4` or later | docledger layer: the lane step's checker, a Bun script (the layer and its gate still install) | `layers.docledger.on`, or the owner picks the docledger layer |
| `node_modules/.bin/lefthook version` | a version | core: every git hook and the hook-receipts gate | `detected.lefthook` |
| `node_modules/.bin/oxlint --version` | `Version: <v>` | core: the `slop-check` gate | `detected.oxlint` |
| `node -e 'for (const n of ["oxlint","@oxlint/plugins"]) console.log(n, JSON.parse(require("fs").readFileSync("node_modules/" + n + "/package.json", "utf8")).version)'` | two lines, the same version | core: the anti-slop plugin (two versions, or a missing one, make oxlint refuse it) | `detected.oxlint` |
| `node_modules/.bin/biome --version` | `Version: <v>` | core: the `biome-check` gate, the pre-commit fixer and the one-time format of step 3 | `detected.biome` |
| `node_modules/.bin/tsc --version` | `Version <v>` | core: `type-check` | `detected.typescriptPackage` |
| `node -e 'try { console.log(JSON.parse(require("fs").readFileSync("node_modules/oxc-parser/package.json", "utf8")).version) } catch { console.log("oxc-parser not installed") }'` | `0.161.<n>`, or `oxc-parser not installed` | the mirrors, test-clones and type-laundering gates (not a STOP) | `layers.drift.on` |
| `node -e 'for (const n of ["@types/node","bun-types","@types/bun"]) { try { console.log("node types", n, JSON.parse(require("fs").readFileSync("node_modules/" + n + "/package.json", "utf8")).version); process.exit(0) } catch {} } console.log("node types MISSING"); process.exit(1)'` | `node types <name> <v>` | `type-check`, from the install commit on (STOP, see below) | `detected.typescript` |
| `node_modules/.bin/vitest --version` | `vitest/<v> …` | core: the drift guard and the unit temp-dir helper | `detected.vitest` |
| `node_modules/.bin/playwright --version` | `Version <v>` | lanes-e2e: the e2e gates, the sweep that seeds `e2e-freshness`, red-arm recording | `detected.playwright` |
| `node -e 'const x=require("@playwright/test").chromium.executablePath(); console.log(require("fs").existsSync(x) ? "browsers ok" : "browsers MISSING: " + x)'` | `browsers ok` | lanes-e2e, the same | `detected.playwright` |

Whether a missing `node_modules/.bin/lefthook` means the host was never installed
depends on the host: lefthook's postinstall writes the hooks, and a package manager may
not run a dependency's postinstall (npm with `ignore-scripts=true` in the host's
`.npmrc`; pnpm 12.12.0 does not run an unallowed build script and exits 1). Check on
this host: does `node_modules/.bin/lefthook` exist, and does the hooks directory of
1d hold a lefthook wrapper (see below for which)? No binary: the host was never
installed, say so to the owner. Both present: the postinstall ran. Measured with
lefthook 2.1.12 and 2.2.4 in a git repo with no `lefthook.yml` and no
`core.hooksPath`: npm 10 and 11.19.1, yarn 1.22.22 and bun 1.4.4 run the postinstall,
and it writes a 42-line `lefthook.yml` of comments only (the same bytes in both
versions) and one hook, `prepare-commit-msg`, no other. Only npm 11.19.1 says anything
(`npm warn install-scripts ... not yet covered by allowScripts`) and it runs it anyway.
Step 1c says what to do with that `lefthook.yml`. A binary and no hooks: first look at
whether the host's install succeeded at all, by running
`<install>` and reading its exit status and error. Measured with
lefthook 2.1.12 as a devDependency and default settings: `pnpm install` exits 1 on
11.29.0 and 12.12.0 with `ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: lefthook@2.1.12`,
and pnpm 10.34.9 only warns and exits 0; on all three the binary is present and no hooks
are written. That is a host finding for the owner and a STOP here, because this skill
never edits the host's pnpm settings. The installer prints a note with the change that
clears it: `allowBuilds:` with `lefthook: false` in `pnpm-workspace.yaml` clears it on
10.34.9, 11.29.0 and 12.12.0 and writes no `lefthook.yml` and no hook. `lefthook: true`,
and `pnpm approve-builds --all` (which writes that), also clear it on all three, but
lefthook's postinstall then writes a `lefthook.yml` stub and a hook into the host, which
the installer does not want. pnpm's own `ERR_PNPM_IGNORED_BUILDS` message sends the owner
to `pnpm approve-builds`, which is that wrong fix, so name the `allowBuilds` change to the
owner yourself (the README's Install section says it too). An `onlyBuiltDependencies` key does not clear it on 11.29.0
or 12.12.0, in `pnpm-workspace.yaml` or in package.json. The owner makes the change the
note names, then you start over. When the install succeeded and there are still no
hooks, the postinstall did not run here (an `ignore-scripts` setting, for one), which is
not a defect of the install. The installer's `init` runs `lefthook install` through
the package manager itself: `npx lefthook install` on npm, `<pm> lefthook install` on
bun, pnpm and yarn. It adds `--force` when core.hooksPath is already set to git's
default hooks directory, or when lefthook already owns every hook in a custom hooks
path. It does this only where bd does not own the hooks path.

**oxc-parser's version.** The mirrors, test-clones and type-laundering gates parse with
`oxc-parser` 0.161.0, the version their output is measured against, and need no
`typescript` package, so TypeScript 7 keeps them. Without that version the installer
leaves those three gates out, prints a note naming them and the reason, and adds the
`oxc-parser` row to `missingPackages`. That is NOT a STOP: the row goes to the step 2
table. Inferred mode answers it `install` when the drift layer is on. If the owner answers
`skip`, write the three as `not installed: no oxc-parser 0.161.0` in the plan and the receipt.
The parser supports Node `^20.19.0 || >=22.12.0`, which is narrower than the `>=18` of
repo-gates. The Node judged is the host's pin (`.nvmrc`, `.node-version`, `.tool-versions`,
`volta.node`, `engines.node`, the first found), else the Node that runs the installer. On an
older Node, inferred mode answers `skip` and the installer prints a note. A pin that is a range
or an alias cannot be judged: inferred mode answers `install` and the installer prints a note.

**Node types.** The installed `tests/**/*.ts` helpers import `node:fs`, `node:os` and
`node:path`, so `type-check` is red at the install commit on a host whose typescript
cannot resolve node types. `@types/node`, `bun-types` or `@types/bun` is enough (each
of the last two depends on `@types/node`). The installer only prints a note about
it; it installs nothing. If the check prints `node types MISSING`, the `node-types` row of `missingPackages`
names `@types/node`: the step 2 table shows it, and says that `type-check` is red from the install commit on
unless the owner answers `install` (or adds it first and you start over). Do not find this out at step 3.

With the package present, the package alone is not enough on TypeScript 6. TypeScript 6 loads no `@types`
package unless `compilerOptions.types` names it, and a `types` list without `node` unloads it on any TypeScript.
The plan holds the answer as `detected.nodeTypesLoaded`. When it is false with `detected.nodeTypes` set, the
`tsconfig.json` row of `hostFiles` is the edit that adds `node`: step 3 commits it where the installer made it, and
step 4 makes it by hand where the row is a `NOT edited` note. It is not a STOP here.

**Any other missing row:** STOP and name the tool and the layer it blocks. The owner
either adds it and you start over, or says to proceed with that layer or part
skipped. A skip is written into the plan and the receipt with this reason. Never skip
silently, and never add a package the owner did not say yes to.
