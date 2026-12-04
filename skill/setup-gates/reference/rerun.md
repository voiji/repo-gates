# Running it a second time

Each step is safe to repeat. Step 1 needs a clean tree again. A dry run on an
installed host lists every file under `skipped:` as `(exists — --force to
overwrite)`, the process section as unchanged, each host file under `host files:` as
`present` and bd's chain files as unchanged, and it has no `wrote:` list. Then
there is nothing to install: skip steps 3 to 5 and re-run 6 and 7. The installer
REPLAYS its notes on a second run, in full. Read them as information, not tasks: act
on none of them. In particular `lefthook.yml already defines …` means the block is
there and untouched (do not merge anything), and the temp-dirs, globalSetup, port,
lease and biome notes describe what step 4 and step 3 already did the first time.
Installed files are the host's copies, formatted by its biome, so they may differ from
the payload byte for byte; the `skipped: (exists …)` list compares nothing. `bd init` is not
re-run where `.beads` exists. The memory seed is not touched where a `MEMORY.md`
exists. A seeded ratchet's `--write` only ratchets down. A newer payload does NOT
reach installed files without `--force`, which overwrites host edits. That upgrade
is a separate, owner-reviewed change, not this skill.

## The choices of step 2

A re-run reads the last receipt (`repo-gates-receipt.md` in the host's git directory) before it asks
anything. Its `choices` lines record, for every layer and every missing package, the answer, whether
it was `inferred` or `picked`, and the evidence. The skill takes a fresh `init --plan-json` and compares,
row by row, the recorded evidence with what the fresh object holds:

- a layer: `inferred.<name>.evidence`. A layer the install put on disk names its marker file in
  both, so it holds. A layer whose file, dependency or other fact changed since (Playwright was added, a
  `CLAUDE.md` appeared, `.beads/` was removed) has different evidence;
- a package: the recorded evidence holds while `missingPackages` still has its row: for `still missing:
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
