# Step 5 — seed the ratchets: reasons and preconditions

The reason "initial seed at install" goes in the seed commit's message: the writers
regenerate their file and drop any key they do not own. Where the file has a reason
field of its own (`why` in `scripts/e2e-baseline.json`, `--reason` for red arms),
use it as well. A write that prints "nothing to hold" and changes no file is
recorded as `not seeded: nothing to hold yet`, and its gate stays `skip`.

| ratchet | before it can be seeded |
|---|---|
| `scripts/check-breakpoints.mjs` | a clean tree; writes nothing until a width media feature exists |
| `scripts/check-test-clones.mjs`, `scripts/check-type-laundering.mjs` | typescript in `node_modules` with a major below 7, a clean tree. On typescript 7 the gates are not installed (the installer's note says so): `not seeded: gate not installed, typescript 7` |
| `scripts/check-parked-items.mjs` (board baseline) | the board layer, a green `node scripts/board-sync.mjs`; writes 0 rows and the commit |
| `scripts/check-review-undone.mjs` | the board layer, a clean tree; writes 0 and the commit |
| `scripts/check-red-arms.mjs` (allowlist) | one recorded red arm under `docs/oracles/`, see "The first red-arm record" below; seed with `--write --raise-baseline --reason "initial seed at install"` |
| `scripts/check-e2e-freshness.mjs` | a sweep: `bash scripts/e2e-full.sh` on the clean tree (browsers, the dev server on its port), then `--write --raise-baseline`. The sweep may be read through a pipe. A dirty tree is refused, and the refusal names the paths: an untracked `test-results` directory means add it to `.gitignore` and commit |

A precondition that cannot be met here is `not seeded: <what is missing>`, not a
failure of the step.

## The first red-arm record

`node scripts/check-red-arms.mjs --write --raise-baseline --reason "initial seed at
install"` on a host with no `docs/oracles/*.json` prints `no docs/oracles/*.json record
exists, so there is nothing to seed around` and `check-red-arms FAILED.`, and exits 1.
That is not a failure of the host or of the step, whatever the word says: the
gate switches on for every tracked e2e spec (the files your Playwright `testDir`/`testMatch` name, read as text by `scripts/lib/spec-set.mjs`; `tests/e2e/*.spec.ts` when the config names neither) only once a first record exists,
so until then there is nothing to seed. Record `not seeded: no red arm recorded` (the
step 5 loop treats this exit 1 the same way, as unseeded, not red).

A record is project work: the manifest holds the project's own aiming guards. Write
one only when the owner asks for a first red arm and names the spec; otherwise leave
the line as above. Never write `docs/oracles/<id>.json` by hand: the recorder runs the
spec broken and whole and writes it.

The manifest is `scripts/red-arms/<id>.manifest.json` (the shape the recorder reads,
from `scripts/record-red-arm.mjs` and `scripts/red-arm-record.mjs`):

| field | holds |
|---|---|
| `id` | the record's name; it writes `docs/oracles/<id>.json` |
| `spec` | the Playwright spec, e.g. `tests/e2e/<name>.spec.ts` (or the path under your `testDir`) |
| `assertion` | the assertion's source text; it must appear in the spec (whitespace ignored) |
| `mutation.broke` | what the broken copy breaks, in a sentence |
| `mutation.restore` | how the file is put back; a byte copy with `cp`, never `git checkout`, `restore` or `stash` |
| `expected_failure_text` | the failure the broken run must print, as an `Error: ` line, see below |
| `aiming_guards` | list of sentences: why the red run failed for THIS reason (page loaded before the read, …) |
| `covers` | `{ "observed": [], "asserted_by_construction": [], "not_falsified": [] }`, lists of strings |
| `threshold`, `threshold_note` | a number or `null`; the note says why (`pass/fail oracle`) |
| `source_ref` | where the claim comes from (a doc path) |
| `mutate.path` | the live file the recorder swaps for the broken copy |
| `mutate.broken_copy` | the broken file's path |
| `mutate.broken_from` | optional, `<rev>:<path>`: when `broken_copy` does not exist, it is written from `git show` of this |
| `config`, `value_pattern` | optional: a sibling Playwright config the spec needs; a regex whose first group is a number read from each run's output |

`expected_failure_text` must appear in the broken run's output as `Error: <text>`
exactly. The bare text also appears in Playwright's code frame, which proves nothing,
so a text that is only in the frame is refused ("went red, but WITHOUT the failure
this record claims"). Take the text from the line after `Error:` in a real failing
run. A bare `playwright test` is refused without the lease; get the real failing run with
the broken file in place, under it:
`bash scripts/e2e-lease.sh with <holder> -- <the playwright command for the spec>`
(`<holder>` is any name, e.g. `red-arm`; the usage is in the header of
`scripts/e2e-lease.sh`). The recorder also refuses a broken run that passes, a restored run that fails or
still carries the text, two identical arms, and an assertion not in the spec.

Run it inside the lease, so both arms share one, from the clean committed tree:

```sh
bash scripts/e2e-lease.sh with red-arm -- node scripts/record-red-arm.mjs scripts/red-arms/<id>.manifest.json
git add docs/oracles/<id>.json scripts/red-arms/<id>.manifest.json    # add -f if docs/ is gitignored
```

Commit, then seed with the command in the table, and commit the allowlist. The
recorder puts a broken file in the working tree for the length of the run and prints
where the good bytes are before it does.
