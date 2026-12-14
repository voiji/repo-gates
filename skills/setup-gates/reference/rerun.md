# Running it a second time

Each step is safe to repeat. Step 1 needs a clean tree again. A dry run on an
installed host lists every file under `skipped:` as `(exists — --force to
overwrite)`, the process section as unchanged, each host file under `host files:` as
`present` and bd's chain files as unchanged, and it has no `wrote:` list. Then
there is nothing to install: skip steps 3 to 5 and re-run 6 and 7. The installer
REPLAYS its notes on a second run, in full. Read them as information, not tasks: act
on none of them, except the six below. In particular `lefthook.yml already defines …` means the block is
there and untouched (do not merge anything), and the temp-dirs, globalSetup, port,
lease and biome notes describe what step 4 and step 3 already did the first time.

A tool added since the last run (oxlint, oxfmt, a test runner) gives the plan a new gate row.
The installer adds each such row to the existing `scripts/gates.sh` itself, and the `wrote:` list shows
`scripts/gates.sh (+ <names>)`. Then the dry run is not empty: do steps 3 to 7 for those rows. These six
notes are tasks. For each one, show the owner the printed text, and on their yes, apply it as printed:

- `lefthook.yml lacks these jobs …`: add each printed job under that hook block's `commands:`.
- `scripts/gates.sh lacks …, and this run did NOT add …`: add the row and its CI skip or background entry.
- `scripts/gates.sh exists, and this run did NOT add its missing rows …`: add the rows that `init --plan-json` lists in `gates`.
- `lefthook.yml still runs the drift guard as a pre-commit job …`: a row of `scripts/gates.sh` runs it now. Delete the
  job as the note says, commit it on its own, or record the owner's no. The variant `lefthook.yml runs the drift guard as a
  pre-commit job …, and scripts/gates.sh has no row that runs it` asks the reverse: add the printed row, and keep the job.
- `<config> already exists and does not load the anti-slop plugin`: the keys were never merged, so `slop-check`
  and the `slop` job are still withheld. Do the tailor row for this note (tailor.md), or record the owner's no.
- `These installed files are older than this repo-gates payload …` or `… differ from this repo-gates payload, and
  scripts/repo-gates-files.json has no entry …`: ask the owner, per file, whether to take the new version. For each
  yes, re-run with `--refresh <path>`, show the owner `git diff` of that file, and commit it on its own. A file the
  tailor step edited loses that edit: do that tailor row again. Record each no in the receipt as `kept, older than the payload`.
Installed files are the host's copies, formatted by its biome, so they may differ from
the payload byte for byte; the `skipped: (exists …)` list compares nothing. `bd init` is not
re-run where `.beads` exists. The memory seed is not touched where a `MEMORY.md`
exists. A seeded ratchet's `--write` only ratchets down. A newer payload does NOT
reach installed files without `--force` or `--refresh <path>`, which overwrite host edits. The
installer names each kept file that is older than its payload (`scripts/repo-gates-files.json` holds
what was installed). A run that writes only that record is not an install: commit it with the next step's
commit. A dry run on a host installed before the record exists lists the record under `wrote:`.

## The choices of step 2

A re-run reads the last receipt (`repo-gates-receipt.md` in the host's git directory) before it asks
anything. Its `choices` lines record, for every layer and every missing package, the answer, whether
it was `inferred` or `picked`, and the evidence. The skill takes a fresh `init --plan-json` and a fresh offer
object (step 2). It compares, row by row, the recorded evidence with what the fresh objects hold:

- a layer: `inferred.<name>.evidence`. A layer the install put on disk names its marker file in
  both, so it holds. A layer whose file, dependency or other fact changed since (Playwright was added, a
  `CLAUDE.md` appeared, `.beads/` was removed) has different evidence;
- a package: the recorded evidence holds while the offer object's `missingPackages` still has its row: for `still missing:
  <command>` with that same `command`, for any other with the same `inferred.packages[].evidence`. A package
  since added, or one recorded as `installed`, has no row left and asks nothing. A row the receipt does not know is new.

Then:

- Every recorded evidence still holds: the skill asks nothing, uses the recorded answers, and shows the
  owner the same table, marked "unchanged since the last receipt".
- One or more changed, or a row is new: the skill asks only about that row, in the form step 2 asks it
  (a layer: on or off; a package: `install`, `skip` or `self`), and keeps the other answers. Every other row
  is not asked about again.
- A `.repo-gates.json` answers over the receipt: its answers are the owner's already.
- No receipt (a first run, or the git directory was cleaned): step 2 asks the one question as usual.

A recorded answer for a part that is already on disk changes nothing there: the installer keeps an
installed layer, and a re-run installs nothing that is already there.
